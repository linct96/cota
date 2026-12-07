import { removeTerminalPanes } from '../../../../shared/terminal-layout'
import { MAX_TERMINALS, ResultError, unwrap } from '../../../../shared/contracts'
import type { CreateWorktreeResult } from '../../../../shared/contracts'
import type { StateCreator } from 'zustand'
import type { TerminalTab, WorkspaceState } from './types'
import { currentWorkspace } from './selectors'

export const createWorktreeActions: StateCreator<
  WorkspaceState,
  [],
  [],
  Pick<WorkspaceState, 'createGitWorktree' | 'refreshWorktrees' | 'removeWorktree'>
> = (set, get) => {
  const scanRequests = new Map<string, number>()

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

    async removeWorktree(id, mode) {
      if (get().removingWorkspace || get().creatingWorktree) return false
      const record = get().worktreeRecords.find((entry) => entry.id === id)
      const removal = { id, mode, path: record?.path, projectPath: record?.projectPath }
      set({ removingWorkspace: id, worktreeRemoval: removal })
      try {
        const result =
          mode === 'unlink'
            ? { removed: unwrap(await window.desktop.unlinkGitWorktree(id)) }
            : unwrap(await window.desktop.removeGitWorktree(id, true))
        if (!result.removed) {
          set({ worktreeRemoval: undefined })
          return false
        }
        const warning = 'warning' in result ? result.warning : undefined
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
              new Set(
                state.tabs.filter((tab) => removed.has(tab.workspaceId)).map((tab) => tab.id),
              ),
            ),
            selectedWorkspaces: Object.fromEntries(
              Object.entries(state.selectedWorkspaces).filter(
                ([, workspaceId]) => !removed.has(workspaceId),
              ),
            ),
            activeTabs: Object.fromEntries(
              Object.entries(state.activeTabs).filter(([workspaceId]) => !removed.has(workspaceId)),
            ),
            worktreeRemoval: warning
              ? { ...removal, outcome: { kind: 'warning', message: warning } }
              : undefined,
          }
        })
        return true
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const errorCode = error instanceof ResultError ? error.code : undefined
        const operationId = error instanceof ResultError ? error.details?.operationId : undefined
        const directoryRemoved =
          error instanceof ResultError && error.details?.gitState === 'removed'
        set((state) => {
          const projectPath = record?.projectPath
          const scan = projectPath ? state.worktreeScans[projectPath] : undefined
          return {
            worktreeRemoval: {
              ...removal,
              ...(errorCode ? { errorCode } : {}),
              ...(operationId ? { operationId } : {}),
              outcome: { kind: 'error', message, directoryRemoved },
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
                      ...(scan?.entries.filter((entry) => entry.record.id !== id) ?? []),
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
        if (record) void get().refreshWorktrees(record.projectPath).catch(console.error)
      }
    },
  }
}
