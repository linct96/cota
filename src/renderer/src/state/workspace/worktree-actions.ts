import { toast } from 'sonner'
import { removeTerminalPanes } from '../../../../shared/terminal-layout'
import {
  MAX_TERMINALS,
  REMOVAL_BLOCKER_LABELS,
  ResultError,
  unwrap,
} from '../../../../shared/contracts'
import type {
  CreateWorktreeResult,
  RemovalBlocker,
  WorktreeRemovalCheck,
  WorktreeRemovalFailure,
  WorktreeRemovalStrategy,
} from '../../../../shared/contracts'
import type { StateCreator } from 'zustand'
import type { TerminalTab, WorkspaceState, WorktreeRemovalSession } from './types'
import { currentWorkspace } from './selectors'

const DISCARDABLE_BLOCKERS = new Set<RemovalBlocker>([
  'DIRTY',
  'UNTRACKED_FILES',
  'IGNORED_CONTENT',
])

function inspectBlockersToFailure(
  check: WorktreeRemovalCheck,
): { phase: 'escalate' | 'failed'; failure: WorktreeRemovalFailure } | undefined {
  const nonSession = check.blockers.filter((entry) => entry !== 'RUNNING_SESSIONS')
  if (!nonSession.length) return undefined
  if (
    check.managed &&
    check.snapshot &&
    nonSession.every((entry) => DISCARDABLE_BLOCKERS.has(entry))
  ) {
    return {
      phase: 'escalate',
      failure: {
        kind: 'dirty_worktree',
        message: '强制删除会永久移除工作树文件夹和其中的本地内容。',
        canForceDelete: true,
      },
    }
  }

  if (nonSession.includes('INITIALIZING')) {
    return {
      phase: 'failed',
      failure: {
        kind: 'initializing',
        message: '工作树正在初始化，请等待完成或停止初始化后再删除。',
        blockers: nonSession,
      },
    }
  }

  if (nonSession.includes('UNMANAGED')) {
    return {
      phase: 'failed',
      failure: {
        kind: 'hard_blocked',
        message: '该工作树为外部关联目录，Cota 不会删除其本地文件夹。',
        blockers: nonSession,
      },
    }
  }

  if (nonSession.includes('MAIN_WORKTREE')) {
    return {
      phase: 'failed',
      failure: {
        kind: 'hard_blocked',
        message: '主工作树或 bare 仓库不可删除。',
        blockers: nonSession,
      },
    }
  }

  if (nonSession.includes('LOCKED')) {
    return {
      phase: 'failed',
      failure: {
        kind: 'hard_blocked',
        message: '工作树已被 Git 锁定。请先解锁，再从工作区发起删除。',
        blockers: nonSession,
      },
    }
  }

  if (nonSession.includes('OWNERSHIP_MISMATCH')) {
    return {
      phase: 'failed',
      failure: {
        kind: 'hard_blocked',
        message: '目标路径未通过托管目录安全校验，已拒绝删除。',
        blockers: nonSession,
      },
    }
  }

  if (nonSession.includes('MISSING_OR_UNKNOWN_PATH') && (!check.managed || !check.snapshot)) {
    return {
      phase: 'failed',
      failure: {
        kind: 'hard_blocked',
        message: '工作树目录不存在或不在 Git 列表中。',
        blockers: nonSession,
      },
    }
  }

  if (
    check.managed &&
    check.snapshot &&
    (nonSession.includes('PRUNABLE') ||
      nonSession.includes('POPULATED_SUBMODULE') ||
      nonSession.includes('MISSING_OR_UNKNOWN_PATH'))
  ) {
    return {
      phase: 'escalate',
      failure: {
        kind: 'git_remove_failed',
        message: nonSession.includes('POPULATED_SUBMODULE')
          ? '工作树包含已初始化的子模块，常规 Git 清理无法执行。'
          : nonSession.includes('MISSING_OR_UNKNOWN_PATH')
            ? '目录仍在磁盘上，但已不在 Git 工作树列表中，常规 Git 清理无法执行。'
            : 'Git 工作树元数据异常，常规 Git 清理无法执行。',
        blockers: nonSession,
        canForceDelete: true,
      },
    }
  }

  const labels = nonSession.map((entry) => REMOVAL_BLOCKER_LABELS[entry]).join('、')
  return {
    phase: 'failed',
    failure: {
      kind: 'hard_blocked',
      message: `无法删除：${labels}。`,
      blockers: nonSession,
    },
  }
}

export const createWorktreeActions: StateCreator<
  WorkspaceState,
  [],
  [],
  Pick<
    WorkspaceState,
    | 'createGitWorktree'
    | 'refreshWorktrees'
    | 'openWorktreeRemoval'
    | 'executeWorktreeRemoval'
    | 'closeWorktreeRemoval'
  >
> = (set, get) => {
  const scanRequests = new Map<string, number>()
  let inspectToken = 0

  function adoptWorktree(
    { record, workspace, worktree }: CreateWorktreeResult,
    scanError?: string,
  ): void {
    set((state) => {
      const scan = state.worktreeScans[record.projectPath]
      const scannedEntry = scan?.entries.find((entry) => entry.record.id === record.id)
      const existing = state.tabs.find((tab) => tab.workspaceId === workspace.id)
      const tab: TerminalTab | undefined =
        !scanError &&
        scannedEntry?.status === 'ready' &&
        !existing &&
        state.tabs.length < MAX_TERMINALS
          ? {
              id: crypto.randomUUID(),
              projectPath: record.projectPath,
              workspaceId: workspace.id,
              title: 'Terminal 1',
              cwd: record.path,
              status: 'starting',
            }
          : undefined
      return {
        worktreeRecords: [
          ...state.worktreeRecords.filter((entry) => entry.id !== record.id),
          record,
        ],
        workspaces: [...state.workspaces.filter((entry) => entry.id !== workspace.id), workspace],
        selectedProject: record.projectPath,
        selectedWorkspaces: { ...state.selectedWorkspaces, [record.projectPath]: workspace.id },
        tabs: tab ? [...state.tabs, tab] : state.tabs,
        activeTabs: tab ? { ...state.activeTabs, [workspace.id]: tab.id } : state.activeTabs,
        focusVersion: state.focusVersion + 1,
        ...(scanError && {
          worktreeCreationScanError: {
            workspaceId: workspace.id,
            projectPath: record.projectPath,
            message: scanError,
          },
        }),
        worktreeScans: {
          ...state.worktreeScans,
          [record.projectPath]: {
            ...scan,
            repository: scan?.repository || {
              status: 'ready',
              projectPath: record.projectPath,
              rootPath: record.projectPath,
              repoCommonDir: record.repoCommonDir,
              isBare: false,
            },
            external: scan?.external.filter((entry) => entry.path !== record.path) || [],
            entries: [
              ...(scan?.entries.filter((entry) => entry.record.id !== record.id) || []),
              scannedEntry || { record, worktree, status: 'ready' },
            ],
          },
        },
      }
    })
  }

  function applyWorktreeRemoved(id: string, nextRemoval?: WorktreeRemovalSession): void {
    set((state) => {
      const removed = new Set(
        state.workspaces
          .filter((entry) => entry.kind === 'git-worktree' && entry.worktreeId === id)
          .map((entry) => entry.id),
      )
      return {
        selectedProject: removed.has(currentWorkspace(state)?.id || '')
          ? undefined
          : state.selectedProject,
        worktreeRecords: state.worktreeRecords.filter((entry) => entry.id !== id),
        workspaces: state.workspaces.filter((entry) => !removed.has(entry.id)),
        tabs: state.tabs.filter((entry) => !removed.has(entry.workspaceId)),
        terminalLayouts: removeTerminalPanes(
          state.terminalLayouts,
          new Set(state.tabs.filter((tab) => removed.has(tab.workspaceId)).map((tab) => tab.id)),
        ),
        selectedWorkspaces: Object.fromEntries(
          Object.entries(state.selectedWorkspaces).filter(
            ([, workspaceId]) => !removed.has(workspaceId),
          ),
        ),
        activeTabs: Object.fromEntries(
          Object.entries(state.activeTabs).filter(([workspaceId]) => !removed.has(workspaceId)),
        ),
        worktreeRemoval: nextRemoval,
      }
    })
  }

  async function inspectActiveRemoval(id: string): Promise<void> {
    const token = ++inspectToken
    try {
      const check = unwrap(await window.desktop.inspectWorktreeRemoval(id))
      if (inspectToken !== token || get().worktreeRemoval?.id !== id) return
      const blocked = inspectBlockersToFailure(check)
      set((state) =>
        state.worktreeRemoval?.id === id
          ? {
              worktreeRemoval: {
                ...state.worktreeRemoval,
                path: check.worktreePath,
                check,
                snapshot: check.snapshot,
                phase: blocked ? blocked.phase : 'confirm',
                failure: blocked?.failure,
              },
            }
          : state,
      )
    } catch (error) {
      if (inspectToken !== token || get().worktreeRemoval?.id !== id) return
      const message = error instanceof Error ? error.message : String(error)
      set((state) =>
        state.worktreeRemoval?.id === id
          ? {
              worktreeRemoval: {
                ...state.worktreeRemoval,
                phase: 'failed',
                failure: {
                  kind: 'hard_blocked',
                  message,
                },
              },
            }
          : state,
      )
    }
  }

  return {
    async createGitWorktree(input) {
      if (get().creatingWorktree || get().removingWorkspace)
        throw new Error('正在处理另一个 Worktree 操作。')
      set({ creatingWorktree: true })
      try {
        unwrap(await window.desktop.selectProject(input.projectPath))
        const result = unwrap(await window.desktop.createGitWorktree(input))
        const scanError = await get()
          .refreshWorktrees(input.projectPath)
          .then(
            (scan) =>
              scan?.error ||
              (scan && scan.repository.status !== 'ready' ? scan.repository.error : undefined),
          )
          .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
        adoptWorktree(result, scanError)
        return result
      } finally {
        set({ creatingWorktree: false })
      }
    },

    async refreshWorktrees(path) {
      const request = (scanRequests.get(path) || 0) + 1
      scanRequests.set(path, request)
      const response = await window.desktop.scanWorktrees(path)
      if (scanRequests.get(path) !== request) return
      const result = unwrap(response)
      set((state) => {
        const previous = state.worktreeScans[path]
        const scan = {
          ...result,
          external:
            result.error || result.repository.status !== 'ready'
              ? previous?.external || result.external
              : result.external,
          entries: result.entries.map((entry) => {
            const old = previous?.entries.find(({ record }) => record.id === entry.record.id)
            if (entry.status === 'unavailable' && old?.status === 'missing') return old
            return { ...entry, worktree: entry.worktree || old?.worktree }
          }),
        }
        return {
          worktreeScans: { ...state.worktreeScans, [path]: scan },
          ...(state.worktreeCreationScanError?.projectPath === path &&
            result.repository.status === 'ready' &&
            !result.error && { worktreeCreationScanError: undefined }),
        }
      })
      return result
    },

    async openWorktreeRemoval(id) {
      if (get().worktreeRemoval || get().removingWorkspace || get().creatingWorktree) return
      const record = get().worktreeRecords.find((entry) => entry.id === id)
      const workspace = get().workspaces.find(
        (entry) => entry.kind === 'git-worktree' && entry.worktreeId === id,
      )
      set({
        worktreeRemoval: {
          id,
          name: workspace?.name,
          path: record?.path,
          projectPath: record?.projectPath,
          phase: 'inspecting',
        },
      })
      await inspectActiveRemoval(id)
    },

    async executeWorktreeRemoval(strategy: WorktreeRemovalStrategy) {
      const session = get().worktreeRemoval
      if (
        !session?.check ||
        session.phase !== (strategy === 'git' ? 'confirm' : 'escalate') ||
        get().removingWorkspace ||
        get().creatingWorktree
      )
        return false
      const record = get().worktreeRecords.find((entry) => entry.id === session.id)
      set({
        removingWorkspace: session.id,
        worktreeRemoval: {
          ...session,
          phase: 'executing',
          executingAction: strategy,
          failure: undefined,
          warning: undefined,
        },
      })
      let confirmationExpired = false
      try {
        const result = unwrap(
          await window.desktop.removeGitWorktree(session.id, {
            strategy,
            expectedCheckout: session.check.checkout,
            expectedBranchMerged: session.check.branchMerged,
            expectedFingerprint: session.snapshot?.fingerprint,
          }),
        )
        if (result.removed) {
          if (result.warning) {
            applyWorktreeRemoved(session.id, {
              ...session,
              phase: 'warning',
              executingAction: undefined,
              failure: undefined,
              warning: { message: result.warning, operationId: result.operationId },
            })
          } else {
            applyWorktreeRemoved(session.id, undefined)
            const branch = session.check.currentBranch
            toast.success('已删除工作树', {
              description: branch
                ? `${session.name || branch}（已删除分支 ${branch}）`
                : session.name,
            })
          }
          return true
        }
        const failure = result.failure ?? {
          kind: 'git_remove_failed' as const,
          message: '工作树删除未完成。',
        }
        if (failure.kind === 'checkout_changed' || failure.kind === 'snapshot_changed') {
          confirmationExpired = true
          const change =
            failure.kind === 'checkout_changed'
              ? '工作树分支、提交或合并状态已变化'
              : '工作树内容已变化'
          set({
            worktreeRemoval: {
              ...session,
              phase: 'failed',
              executingAction: undefined,
              check: undefined,
              snapshot: undefined,
              failure: {
                kind: failure.kind,
                message: `${change}，未执行删除。请关闭此窗口后，从工作区重新发起删除。`,
                terminalsClosed: failure.terminalsClosed,
              },
            },
          })
          return false
        }
        const directoryRemoved = Boolean(failure.directoryRemoved)
        const nextPhase = failure.canForceDelete ? 'escalate' : 'failed'
        set((state) => {
          const projectPath = record?.projectPath
          const scan = projectPath ? state.worktreeScans[projectPath] : undefined
          return {
            worktreeRemoval: {
              ...session,
              phase: nextPhase,
              executingAction: undefined,
              snapshot: failure.snapshot ?? session.snapshot,
              failure: { ...failure, operationId: result.operationId },
            },
            ...(directoryRemoved &&
              record && {
                worktreeScans: {
                  ...state.worktreeScans,
                  [record.projectPath]: {
                    ...scan,
                    repository: scan?.repository ?? {
                      status: 'unavailable',
                      projectPath: record.projectPath,
                      code: 'REPOSITORY_UNAVAILABLE',
                      error: failure.message,
                    },
                    external: scan?.external ?? [],
                    entries: [
                      ...(scan?.entries.filter((entry) => entry.record.id !== session.id) ?? []),
                      { record, status: 'missing', error: failure.message },
                    ],
                  },
                },
              }),
          }
        })
        return false
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const operationId = error instanceof ResultError ? error.details?.operationId : undefined
        const directoryRemoved =
          error instanceof ResultError && error.details?.gitState === 'removed'
        set((state) => {
          const projectPath = record?.projectPath
          const scan = projectPath ? state.worktreeScans[projectPath] : undefined
          return {
            worktreeRemoval: {
              ...session,
              phase: 'failed',
              executingAction: undefined,
              failure: {
                kind: directoryRemoved ? 'config_persist_failed' : 'hard_blocked',
                message,
                directoryRemoved,
                operationId,
              },
            },
            ...(directoryRemoved &&
              record && {
                worktreeScans: {
                  ...state.worktreeScans,
                  [record.projectPath]: {
                    ...scan,
                    repository: scan?.repository ?? {
                      status: 'unavailable',
                      projectPath: record.projectPath,
                      code: 'REPOSITORY_UNAVAILABLE',
                      error: message,
                    },
                    external: scan?.external ?? [],
                    entries: [
                      ...(scan?.entries.filter((entry) => entry.record.id !== session.id) ?? []),
                      { record, status: 'missing', error: message },
                    ],
                  },
                },
              }),
          }
        })
        return false
      } finally {
        set({ removingWorkspace: undefined })
        if (!confirmationExpired && record)
          void get().refreshWorktrees(record.projectPath).catch(console.error)
      }
    },

    closeWorktreeRemoval() {
      if (get().removingWorkspace) return
      inspectToken++
      set({ worktreeRemoval: undefined })
    },
  }
}
