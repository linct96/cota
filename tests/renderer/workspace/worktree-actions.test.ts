import { api } from './workspace.fixture'
import { describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { CreateWorktreeResult, Result, WorktreeScan } from '../../../src/shared/contracts'
import { DEFAULT_CONFIG } from '../../../src/shared/contracts'
import { currentWorkspace, useWorkspace } from '../../../src/renderer/src/state/workspace'
import { useSourceControl } from '../../../src/renderer/src/state/source-control-store'

import { managedWorktree, scanFor } from './worktree.fixture'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

describe('Worktree transactions and recovery', () => {
  it('adopts only Main success once, prevents duplicate submission and retains Worktree after Shell failure', async () => {
    await useWorkspace.getState().bootstrap()
    const value = managedWorktree()
    const input = {
      projectPath: value.record.projectPath,
      name: 'My work',
      branchName: 'feature',
      baseRef: 'HEAD',
      planId: value.record.id,
    }
    let finish!: (result: Result<CreateWorktreeResult>) => void
    vi.mocked(api.createGitWorktree).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    vi.mocked(api.scanWorktrees).mockResolvedValue({ ok: true, value: scanFor(value) })
    const creating = useWorkspace.getState().createGitWorktree(input)
    await expect(useWorkspace.getState().createGitWorktree(input)).rejects.toThrow(
      '另一个 Worktree',
    )
    expect(useWorkspace.getState().workspaces).toEqual([])
    await vi.waitFor(() => expect(api.createGitWorktree).toHaveBeenCalledOnce())
    finish({ ok: true, value })
    expect(await creating).toEqual(value)
    const state = useWorkspace.getState()
    expect(state.workspaces).toEqual([value.workspace])
    expect(state.worktreeRecords).toEqual([value.record])
    expect(currentWorkspace(state)).toEqual(value.workspace)
    expect(state.tabs).toHaveLength(1)
    expect(state.tabs[0]).toMatchObject({
      workspaceId: value.workspace.id,
      cwd: value.record.path,
      status: 'starting',
    })
    state.updateTab(state.tabs[0].id, { status: 'error', error: 'Shell startup failed' })
    expect(useWorkspace.getState().worktreeRecords).toEqual([value.record])
    expect(api.removeGitWorktree).not.toHaveBeenCalled()
    state.newTerminal()
    expect(useWorkspace.getState().tabs).toHaveLength(2)
    expect(useWorkspace.getState().tabs[1].cwd).toBe(value.record.path)
    const tab = useWorkspace.getState().tabs[1]
    state.updateTab(tab.id, { status: 'running' })
    await state.closeTab(tab.id)
    const history = useSourceControl.getState().sessions[value.workspace.id]!.closedTabs
    useWorkspace.setState({ worktreeScans: {} })
    expect(state.newTerminal()).toBeUndefined()
    expect(useWorkspace.getState().terminalWorktreeErrorId).toBeUndefined()
    expect(toast.error).toHaveBeenCalledWith(
      'Worktree 不可用，无法新建终端。',
      expect.objectContaining({ description: '暂时无法确认 Worktree 状态。' }),
    )
    const scan = scanFor(value)
    scan.entries[0].status = 'missing'
    scan.entries[0].error = 'Git 已不再登记此目录。'
    useWorkspace.setState({ worktreeScans: { [value.record.projectPath]: scan } })
    state.shortcut('reopen-tab')
    expect(useWorkspace.getState().tabs).toHaveLength(1)
    expect(useSourceControl.getState().sessions[value.workspace.id]!.closedTabs).toBe(history)
    expect(toast.error).toHaveBeenLastCalledWith('Worktree 不可用，无法新建终端。', {
      id: `worktree-terminal-unavailable:${value.workspace.id}`,
      description: scan.entries[0].error,
    })
    scan.entries[0].status = 'ready'
    state.shortcut('reopen-tab')
    expect(useWorkspace.getState().terminalWorktreeErrorId).toBeUndefined()
    expect(useWorkspace.getState().tabs[1]).toMatchObject({
      workspaceId: value.workspace.id,
      cwd: value.record.path,
      status: 'starting',
    })
    expect(useWorkspace.getState().tabs[1].id).not.toBe(tab.id)
  })

  it('uses the empty terminal state unless a file preview hides it', () => {
    vi.mocked(toast.error).mockClear()
    const value = managedWorktree()
    const projectPath = value.record.projectPath
    useWorkspace.setState({ selectedProject: projectPath, workspaces: [value.workspace] })
    const { shortcut, openFile } = useWorkspace.getState()

    shortcut('new-terminal')
    expect(useWorkspace.getState().terminalWorktreeErrorId).toBe(value.workspace.id)
    expect(toast.error).not.toHaveBeenCalled()

    openFile(value.workspace.id, 'README.md')
    shortcut('new-terminal')
    expect(toast.error).toHaveBeenCalledOnce()
    expect(useWorkspace.getState().tabs).toEqual([])
  })

  it('keeps the created Worktree without opening a terminal when its first scan fails', async () => {
    const value = managedWorktree()
    const projectPath = value.record.projectPath
    vi.mocked(api.createGitWorktree).mockResolvedValueOnce({ ok: true, value })
    let finishScan!: (result: Result<WorktreeScan>) => void
    vi.mocked(api.scanWorktrees).mockReturnValueOnce(
      new Promise((resolve) => {
        finishScan = resolve
      }),
    )
    const { createGitWorktree, refreshWorktrees, newTerminal } = useWorkspace.getState()
    const creating = createGitWorktree({
      projectPath,
      name: value.workspace.name,
      branchName: 'feature',
      baseRef: 'HEAD',
      planId: value.record.id,
    })
    await vi.waitFor(() => expect(api.scanWorktrees).toHaveBeenCalledWith(projectPath))
    expect(useWorkspace.getState().tabs).toEqual([])
    finishScan({ ok: false, error: '扫描请求失败' })
    await expect(creating).resolves.toEqual(value)
    expect(useWorkspace.getState()).toMatchObject({
      workspaces: [value.workspace],
      worktreeRecords: [value.record],
      tabs: [],
      worktreeCreationScanError: {
        workspaceId: value.workspace.id,
        projectPath,
        message: '扫描请求失败',
      },
    })
    vi.mocked(api.scanWorktrees).mockResolvedValueOnce({ ok: true, value: scanFor(value) })
    await refreshWorktrees(projectPath)
    expect(useWorkspace.getState().worktreeCreationScanError).toBeUndefined()
    expect(newTerminal()).toBeDefined()
    expect(useWorkspace.getState().tabs[0].cwd).toBe(value.record.path)
  })

  it('keeps selection, tabs and workspace unchanged on partial create failure', async () => {
    await useWorkspace.getState().bootstrap()
    const before = useWorkspace.getState()
    vi.mocked(api.createGitWorktree).mockResolvedValueOnce({
      ok: false,
      error: '登记写入失败',
      code: 'CONFIG_PERSIST_FAILED',
      details: { path: '/tmp/preserved', gitState: 'created', operationId: 'operation' },
    })
    await expect(
      before.createGitWorktree({
        projectPath: '/tmp/project',
        name: 'n',
        branchName: 'feature',
        baseRef: 'HEAD',
        planId: 'p',
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining('/tmp/preserved'),
      code: 'CONFIG_PERSIST_FAILED',
      details: { path: '/tmp/preserved', gitState: 'created', operationId: 'operation' },
    })
    expect(useWorkspace.getState()).toMatchObject({
      selectedProject: before.selectedProject,
      workspaces: before.workspaces,
      tabs: before.tabs,
      worktreeRecords: before.worktreeRecords,
      creatingWorktree: false,
    })
    expect(api.removeGitWorktree).not.toHaveBeenCalled()
  })

  it('retains identity-mismatched and unregistered Host sessions as diagnostics, never inventing local bindings', async () => {
    const value = managedWorktree()
    const session = {
      id: crypto.randomUUID(),
      projectPath: value.record.projectPath,
      workspaceId: value.workspace.id,
      cwd: value.record.path,
      workspaceKind: 'git-worktree' as const,
      worktreeId: value.record.id,
      repoCommonDir: value.record.repoCommonDir,
      cols: 80,
      rows: 24,
      exited: false,
    }
    const orphan = {
      ...session,
      id: crypto.randomUUID(),
      worktreeId: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
    }
    const mismatch = { ...session, id: crypto.randomUUID(), cwd: '/tmp/wrong' }
    vi.mocked(api.bootstrap).mockResolvedValueOnce({
      ok: true,
      value: {
        config: {
          ...structuredClone(DEFAULT_CONFIG),
          projects: [session.projectPath],
          worktreeRecords: [value.record],
          layout: {
            workspaces: [value.workspace],
            tabs: [],
            selectedWorkspaces: {},
            activeTabs: {},
          },
        },
        sessions: [session, orphan, mismatch],
      },
    })
    await useWorkspace.getState().bootstrap()
    expect(useWorkspace.getState().tabs).toMatchObject([{ id: session.id, status: 'running' }])
    expect(useWorkspace.getState().orphanSessions).toEqual([orphan, mismatch])
    expect(useWorkspace.getState().workspaces).toEqual([value.workspace])
    expect(api.createTerminal).not.toHaveBeenCalled()
  })

  it('preserves last branch and external list on unavailable queries and ignores stale responses', async () => {
    const value = managedWorktree()
    const good = scanFor(value)
    good.external = [{ ...value.worktree, path: '/tmp/external', managedByCota: false }]
    useWorkspace.setState({
      worktreeRecords: [value.record],
      worktreeScans: { [value.record.projectPath]: good },
    })
    vi.mocked(api.scanWorktrees).mockResolvedValueOnce({
      ok: true,
      value: {
        ...good,
        error: 'Git timeout',
        external: [],
        entries: [{ record: value.record, status: 'unavailable', error: 'Git timeout' }],
      },
    })
    await expect(
      useWorkspace.getState().refreshWorktrees(value.record.projectPath),
    ).resolves.toMatchObject({ error: 'Git timeout', external: [] })
    expect(useWorkspace.getState().worktreeScans[value.record.projectPath]).toMatchObject({
      external: good.external,
      entries: [{ status: 'unavailable', worktree: value.worktree }],
    })
    let old!: (result: Result<WorktreeScan>) => void
    vi.mocked(api.scanWorktrees).mockReturnValueOnce(
      new Promise((resolve) => {
        old = resolve
      }),
    )
    const waiting = useWorkspace.getState().refreshWorktrees(value.record.projectPath)
    const latest = scanFor({ ...value, worktree: { ...value.worktree, branch: null } })
    vi.mocked(api.scanWorktrees).mockResolvedValueOnce({ ok: true, value: latest })
    await useWorkspace.getState().refreshWorktrees(value.record.projectPath)
    old({ ok: true, value: good })
    await expect(waiting).resolves.toBeUndefined()
    expect(
      useWorkspace.getState().worktreeScans[value.record.projectPath]!.entries[0].worktree?.branch,
    ).toBeNull()
    vi.mocked(api.scanWorktrees).mockResolvedValueOnce({ ok: false, error: '扫描请求失败' })
    await expect(
      useWorkspace.getState().refreshWorktrees(value.record.projectPath),
    ).rejects.toThrow('扫描请求失败')
    expect(useWorkspace.getState().worktreeRemoval).toBeUndefined()
  })

  it('blocks renaming a missing Worktree and removes only its Cota association', async () => {
    const value = managedWorktree()
    const scan = scanFor(value)
    scan.entries[0].status = 'missing'
    useWorkspace.setState({
      workspaces: [value.workspace],
      worktreeRecords: [value.record],
      worktreeScans: { [value.record.projectPath]: scan },
    })
    vi.mocked(api.scanWorktrees).mockResolvedValue({ ok: true, value: scan })
    vi.mocked(api.unlinkGitWorktree)
      .mockResolvedValueOnce({ ok: false, error: '无法解除关联' })
      .mockResolvedValueOnce({ ok: true, value: false })
      .mockResolvedValueOnce({ ok: true, value: true })

    const { renameWorkspace, removeWorkspace, removeWorktree } = useWorkspace.getState()
    await expect(removeWorktree(value.record.id, 'unlink')).resolves.toBe(false)
    expect(useWorkspace.getState().worktreeRemoval).toMatchObject({
      id: value.record.id,
      mode: 'unlink',
      outcome: { kind: 'error', message: '无法解除关联' },
    })
    expect(renameWorkspace(value.workspace.id, 'new name')).toBe(false)
    expect(await removeWorkspace(value.workspace.id, 'unlink')).toBe(false)
    expect(useWorkspace.getState().worktreeRemoval).toBeUndefined()
    expect(useWorkspace.getState().workspaces).toEqual([value.workspace])
    expect(await removeWorkspace(value.workspace.id, 'unlink')).toBe(true)
    expect(useWorkspace.getState().workspaces).toEqual([])
    expect(useWorkspace.getState().worktreeRecords).toEqual([])
    expect(api.unlinkGitWorktree).toHaveBeenLastCalledWith(value.record.id)
    expect(api.removeGitWorktree).not.toHaveBeenCalled()
  })

  it('keeps metadata on cancellation or deletion failure; only confirmed success removes it', async () => {
    const value = managedWorktree()
    const local = {
      id: crypto.randomUUID(),
      projectPath: value.record.projectPath,
      name: '工作区',
      kind: 'local' as const,
    }
    useWorkspace.setState({
      workspaces: [local, value.workspace],
      worktreeRecords: [value.record],
      projects: [value.record.projectPath],
      selectedProject: value.record.projectPath,
      selectedWorkspaces: { [value.record.projectPath]: value.workspace.id },
    })
    vi.mocked(api.scanWorktrees).mockResolvedValue({ ok: true, value: scanFor(value) })
    vi.mocked(api.removeGitWorktree).mockResolvedValueOnce({
      ok: true,
      value: { removed: false, cancelled: true, operationId: 'cancelled' },
    })
    expect(await useWorkspace.getState().removeWorkspace(value.workspace.id)).toBe(false)
    expect(useWorkspace.getState().worktreeRemoval).toBeUndefined()
    expect(useWorkspace.getState().workspaces).toEqual([local, value.workspace])
    expect(currentWorkspace(useWorkspace.getState())).toEqual(value.workspace)
    let failRemoval!: (result: Result<never>) => void
    vi.mocked(api.removeGitWorktree).mockReturnValueOnce(
      new Promise((resolve) => (failRemoval = resolve)),
    )
    let finishScan!: (result: Result<WorktreeScan>) => void
    vi.mocked(api.scanWorktrees).mockReturnValueOnce(
      new Promise((resolve) => {
        finishScan = resolve
      }),
    )
    const failedRemoval = useWorkspace.getState().removeWorkspace(value.workspace.id)
    expect(useWorkspace.getState().worktreeRemoval).toMatchObject({
      id: value.record.id,
      mode: 'delete',
    })
    expect(await useWorkspace.getState().removeWorkspace(value.workspace.id)).toBe(false)
    expect(api.removeGitWorktree).toHaveBeenCalledTimes(2)
    failRemoval({
      ok: false,
      error: '目录已删除，登记待修复；请重新扫描后手动取消关联。',
      code: 'CONFIG_PERSIST_FAILED',
      details: { gitState: 'removed' },
    })
    await expect(failedRemoval).resolves.toBe(false)
    expect(useWorkspace.getState().worktreeRemoval?.outcome).toEqual({
      kind: 'error',
      directoryRemoved: true,
      message: '目录已删除，登记待修复；请重新扫描后手动取消关联。',
    })
    expect(useWorkspace.getState().worktreeRecords).toEqual([value.record])
    expect(currentWorkspace(useWorkspace.getState())).toEqual(value.workspace)
    const scanState = () => useWorkspace.getState().worktreeScans[value.record.projectPath]
    expect(scanState()?.entries[0].status).toBe('missing')
    finishScan({
      ok: true,
      value: {
        ...scanFor(value),
        error: '无法重新扫描',
        entries: [{ record: value.record, status: 'unavailable' }],
      },
    })
    await vi.waitFor(() => expect(scanState()?.error).toBe('无法重新扫描'))
    expect(scanState()?.entries[0].status).toBe('missing')
    vi.mocked(api.removeGitWorktree).mockResolvedValueOnce({
      ok: true,
      value: { removed: true, operationId: 'removed', warning: 'branch retained' },
    })
    expect(await useWorkspace.getState().removeWorkspace(value.workspace.id)).toBe(true)
    expect(api.removeGitWorktree).toHaveBeenLastCalledWith(value.record.id, true)
    expect(api.removeWorkspace).not.toHaveBeenCalled()
    expect(useWorkspace.getState()).toMatchObject({
      workspaces: [local],
      worktreeRecords: [],
      selectedProject: undefined,
      selectedWorkspaces: {},
      worktreeRemoval: {
        id: value.record.id,
        mode: 'delete',
        outcome: { kind: 'warning', message: 'branch retained' },
      },
      removingWorkspace: undefined,
    })
    expect(currentWorkspace(useWorkspace.getState())).toBeUndefined()
  })
})
