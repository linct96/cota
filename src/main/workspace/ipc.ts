import { dialog, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { resolve } from 'node:path'
import type {
  RemoveWorktreeRequest,
  WorkspaceLayout,
  WorkspaceTarget,
  WorktreeScan,
} from '../../shared/contracts'
import { PRESET_OPENERS } from '../../shared/open-with'
import type { IpcHandler } from '../app/ipc'
import type { ConfigStore } from '../settings/config-store'
import type { AppLifecycle, RemovalTarget } from '../app/lifecycle'
import type { AppRenderer } from '../app/renderer'
import type { HostClient } from '../host/host-client'
import type { WorktreeManager } from '../git/worktrees/manager'
import type { WorktreeSetupService } from '../git/worktrees/setup'
import type { GitResources } from '../git/ipc'
import { listWorkspaceOpeners, openWorkspaceWith } from '../system/open-with'
import { getWorkspaceOpenerIcons } from '../system/open-with-icons'
import { absolutePath, projectDirectory, workspaceTarget } from '../validation'

export function registerWorkspaceIPC(deps: {
  handle: IpcHandler
  config: ConfigStore
  manager: HostClient
  worktrees: WorktreeManager
  worktreeSetups: WorktreeSetupService
  git: GitResources
  lifecycle: AppLifecycle
  renderer: AppRenderer
  getWindow: () => BrowserWindow | undefined
  warning: string | undefined
  initialBoundsReady: Promise<void>
}): void {
  const { handle, config, manager, worktrees, worktreeSetups, git, lifecycle, renderer } = deps
  const assertLifecycle = () => lifecycle.assertAvailable()
  const terminalRemoval = () => {
    const generation = manager.connectionGeneration
    return {
      sessions: () => {
        manager.assertConnection(generation)
        return manager.request('list', [])
      },
      close: (id: string) => {
        manager.assertConnection(generation)
        return manager.request('close', [id])
      },
    }
  }

  async function removeTarget(target: RemovalTarget): Promise<boolean> {
    if (
      lifecycle.removingWorkspace ||
      worktrees.removing ||
      lifecycle.exitPending ||
      lifecycle.exiting ||
      lifecycle.closingTabs.size
    )
      return false
    const generation = manager.connectionGeneration
    lifecycle.removingWorkspace = target
    try {
      await config.flush()
      const { projectPath, workspaceId } = target
      const { projects, worktreeRecords } = config.snapshot()
      if (!projects.includes(projectPath)) throw new Error('项目不在管理列表中。')
      if (workspaceId) {
        const workspace = { projectPath, workspaceId }
        config.assertBaseWorkspaceRemovable(workspace)
        manager.assertConnection(generation)
        await manager.request('closeWorkspace', [workspace])
        await config.closeWorkspace(workspace)
      } else {
        if (
          worktreeRecords.some(
            (record) => record.projectPath === projectPath && worktrees.initializing.has(record.id),
          )
        )
          throw new Error('项目中有工作树正在初始化，请等待完成后再移除项目。')
        manager.assertConnection(generation)
        await manager.request('closeProject', [projectPath])
        await config.removeProject(projectPath)
      }
      return true
    } catch (error) {
      throw new Error(
        `删除未完成，${target.workspaceId ? '工作区' : '项目'}仍保留；部分终端可能已结束，请重试。${String(error)}`,
      )
    } finally {
      git.prune()
      lifecycle.removingWorkspace = undefined
    }
  }

  handle('app:bootstrap', async () => {
    renderer.ready = true
    const sessions = await manager.bootstrapRequest('list', [])
    const initial = config.snapshot()
    const worktreeScans: Record<string, WorktreeScan> = Object.fromEntries(
      await Promise.all(
        initial.projects.map(async (path) => [path, await worktrees.scanWorktrees(path, sessions)]),
      ),
    )
    for (const session of sessions) {
      if (session.workspaceKind !== 'git-worktree') continue
      const snapshot = config.snapshot()
      if (!snapshot.projects.includes(session.projectPath)) continue
      const record = snapshot.worktreeRecords.find(
        (entry) =>
          entry.id === session.worktreeId &&
          entry.projectPath === session.projectPath &&
          entry.path === session.cwd &&
          entry.repoCommonDir === session.repoCommonDir,
      )
      if (
        record &&
        worktreeScans[record.projectPath]?.entries.some(
          (entry) => entry.record.id === record.id && entry.status === 'ready',
        ) &&
        !snapshot.layout?.workspaces.some(
          (entry) =>
            entry.id === session.workspaceId ||
            (entry.kind === 'git-worktree' && entry.worktreeId === record.id),
        )
      )
        await config.registerWorktree(record, {
          id: session.workspaceId,
          projectPath: session.projectPath,
          name: record.initialBranch || '恢复的 Worktree',
          kind: 'git-worktree',
          worktreeId: record.id,
        })
    }
    await manager.bootstrapRequest('setScrollback', [config.snapshot().preferences.scrollback])
    await deps.initialBoundsReady
    const currentSessions = await manager.bootstrapRequest('list', [])
    const result = {
      config: config.snapshot(),
      sessions: currentSessions,
      warning: deps.warning,
      worktreeScans,
    }
    renderer.sendAgentFocus()
    return result
  })
  handle('workspace:save-layout', async (value: WorkspaceLayout) => {
    if (lifecycle.removingWorkspace) throw new Error('正在移除项目或工作区，请稍后重试。')
    const previous = config.snapshot().layout?.workspaces || []
    await config.saveLayout(value)
    git.prune()
    const current = config.snapshot().layout?.workspaces || []
    const changed = [...previous, ...current].filter(
      (workspace) =>
        JSON.stringify(previous.find((entry) => entry.id === workspace.id)) !==
        JSON.stringify(current.find((entry) => entry.id === workspace.id)),
    )
    git.invalidateProjects(changed.map((workspace) => workspace.projectPath))
  })
  handle('project:grouping', (change: unknown) => {
    assertLifecycle()
    if (lifecycle.removingWorkspace) throw new Error('正在删除项目或工作区，请稍后重试。')
    return config.changeProjectGrouping(change)
  })
  handle('project:open', async () => {
    const window = deps.getWindow()
    if (!window || window.isDestroyed()) throw new Error('当前没有可用窗口。')
    const selected = await dialog.showOpenDialog(window, {
      properties: ['openDirectory'],
      title: 'Open Folder',
    })
    const requested = selected.filePaths[0]
    if (selected.canceled || !requested) return null
    const path = await projectDirectory(requested)
    const requestedPath = resolve(requested)
    assertLifecycle()
    return lifecycle.trackOperation(() => {
      const snapshot = config.snapshot()
      const record =
        snapshot.worktreeRecords.find((entry) => entry.path === requestedPath) ??
        snapshot.worktreeRecords.find((entry) => entry.path === path)
      if (!record) return config.addProject(path)
      if (record.path !== path) throw new Error('已登记的工作树目录指向已改变，无法打开。')
      const workspace = snapshot.layout?.workspaces.find(
        (entry) =>
          entry.kind === 'git-worktree' &&
          entry.worktreeId === record.id &&
          entry.projectPath === record.projectPath,
      )
      if (!workspace) throw new Error('该目录仍有工作树登记，但没有可切换的工作区。')
      return worktrees.withTerminalTarget(
        { projectPath: workspace.projectPath, workspaceId: workspace.id },
        (binding) => {
          assertLifecycle()
          if (binding.cwd !== path || binding.worktreeId !== record.id)
            throw new Error('工作树绑定已改变，请重新打开。')
          return workspace
        },
      )
    })
  })
  handle('project:select', async (value: unknown) => {
    const path = absolutePath(value)
    if (!config.snapshot().projects.includes(path)) throw new Error('请先添加项目。')
    const directory = await projectDirectory(path)
    assertLifecycle()
    if (directory !== path || !config.snapshot().projects.includes(path))
      throw new Error('项目目录已改变，请重新打开。')
  })
  handle('git:inspect-repository', (path: string) => worktrees.inspectRepository(path))
  handle('git:list-worktrees', (path: string) => worktrees.listWorktrees(path))
  handle('worktree-setup:config', (path: string) => worktreeSetups.rules(path))
  handle('worktree-setup:save-config', (path: string, value: unknown) => {
    assertLifecycle()
    worktreeSetups.rules(path)
    return config.saveWorktreeSetup(path, value)
  })
  handle('git:plan-worktree', (input: unknown) => {
    assertLifecycle()
    return worktrees.planWorktree(input)
  })
  handle('git:suggest-worktree-name', (path: string) => {
    assertLifecycle()
    return worktrees.suggestName(path)
  })
  // Background scans need a current snapshot, not a barrier for unrelated terminal creation.
  handle('git:scan-worktrees', async (path: string) =>
    worktrees.scanWorktrees(path, await manager.request('list', [true]), true),
  )
  handle('git:create-worktree', (input: unknown) => {
    assertLifecycle()
    return git.withBranchInvalidation(
      async () => {
        const result = await worktrees.createWorktree(input)
        const setupRule = (input as { setupRule?: unknown }).setupRule
        if (setupRule === undefined) return result
        const { projectPath, id: workspaceId } = result.workspace
        try {
          await worktreeSetups.start({ projectPath, workspaceId }, setupRule, assertLifecycle)
        } catch (error) {
          return { ...result, setupError: error instanceof Error ? error.message : String(error) }
        }
        return result
      },
      input &&
        typeof input === 'object' &&
        'projectPath' in input &&
        typeof input.projectPath === 'string'
        ? input.projectPath
        : undefined,
    )
  })
  handle('git:link-worktree', (path: string, target: string) => {
    assertLifecycle()
    return git.withBranchInvalidation(() => worktrees.linkWorktree(path, target), path)
  })
  handle('git:inspect-removal', async (id: string) =>
    worktrees.inspectRemoval(id, await manager.request('list', [])),
  )
  handle('git:remove-worktree', (id: string, request?: unknown) => {
    assertLifecycle()
    if (lifecycle.closingTabs.size) throw new Error('终端正在关闭，请稍后再删除工作树。')
    if (!request || typeof request !== 'object' || Array.isArray(request))
      throw new Error('删除参数无效。')
    const candidate = request as Record<string, unknown>
    if (
      candidate.strategy !== undefined &&
      candidate.strategy !== 'git' &&
      candidate.strategy !== 'physical'
    )
      throw new Error('删除策略无效。')
    const checkout: unknown = candidate.expectedCheckout
    const checkoutObj =
      checkout && typeof checkout === 'object' && !Array.isArray(checkout)
        ? (checkout as Record<string, unknown>)
        : undefined
    if (
      checkout !== null &&
      (!checkoutObj ||
        (checkoutObj.branch !== null &&
          (typeof checkoutObj.branch !== 'string' || !checkoutObj.branch)) ||
        typeof checkoutObj.head !== 'string' ||
        !/^[\da-f]{40}([\da-f]{24})?$/.test(checkoutObj.head))
    )
      throw new Error('工作树分支或提交标识无效。')
    if (
      candidate.expectedBranchMerged !== undefined &&
      typeof candidate.expectedBranchMerged !== 'boolean'
    )
      throw new Error('分支合并状态参数无效。')
    if (
      candidate.expectedFingerprint !== undefined &&
      (typeof candidate.expectedFingerprint !== 'string' ||
        !/^(?:git|dir)-v1:[\da-f]{64}$/.test(candidate.expectedFingerprint))
    )
      throw new Error('工作区快照指纹无效。')
    const parsed: RemoveWorktreeRequest = {
      strategy: candidate.strategy,
      expectedCheckout: checkout as RemoveWorktreeRequest['expectedCheckout'],
      expectedBranchMerged: candidate.expectedBranchMerged,
      expectedFingerprint: candidate.expectedFingerprint,
    }
    const terminals = terminalRemoval()
    return lifecycle.trackOperation(() =>
      git.withBranchInvalidation(
        () =>
          worktrees.removeWorktree(id, {
            strategy: parsed.strategy,
            expectedCheckout: parsed.expectedCheckout,
            expectedBranchMerged: parsed.expectedBranchMerged,
            expectedFingerprint: parsed.expectedFingerprint,
            deleteBranch: true,
            releaseWatchers: (path) => git.releaseWatchPath(path),
            ...terminals,
          }),
        config.snapshot().worktreeRecords.find((record) => record.id === id)?.projectPath,
      ),
    )
  })
  handle('workspace:path', (target: WorkspaceTarget) =>
    worktrees.withTerminalTarget(target, (binding) => binding.cwd),
  )
  handle('workspace:openers', () => listWorkspaceOpeners(config.snapshot().preferences))
  handle('workspace:opener-icons', (ids: unknown) => {
    if (
      !Array.isArray(ids) ||
      ids.length > 60 ||
      !ids.every((id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id))
    )
      throw new Error('打开方式图标请求参数无效。')

    const requested = new Set(ids)
    const openers = [
      ...listWorkspaceOpeners(config.snapshot().preferences),
      ...PRESET_OPENERS,
    ].filter((opener) => requested.has(opener.id))
    return openers.length ? getWorkspaceOpenerIcons(openers) : {}
  })
  handle('workspace:open-with', async (path: unknown, openerId: unknown) => {
    const directory =
      typeof path === 'string'
        ? absolutePath(path)
        : await worktrees.withTerminalTarget(path as WorkspaceTarget, (binding) => binding.cwd)
    const snapshot = config.snapshot()
    if (typeof path === 'string' && !snapshot.projects.includes(directory))
      throw new Error('请先打开项目目录。')
    const systemFileManager = openerId === 'system-file-manager'
    const opener = snapshot.preferences.openWith.find((entry) => entry.id === openerId)
    if (!systemFileManager && !opener) throw new Error('打开方式不存在，请检查设置。')
    try {
      if (systemFileManager) {
        const error = await shell.openPath(await projectDirectory(directory))
        if (error) throw new Error(error)
      } else if (opener) {
        await openWorkspaceWith(directory, opener)
      }
    } catch (error) {
      await renderer.confirm({
        title: `无法使用 ${systemFileManager ? '文件管理器' : opener?.name} 打开工作区`,
        description: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
  })
  handle('workspace:remove', (value: unknown) => removeTarget(workspaceTarget(value)))
  handle('project:remove', (value: unknown) => removeTarget({ projectPath: absolutePath(value) }))
}
