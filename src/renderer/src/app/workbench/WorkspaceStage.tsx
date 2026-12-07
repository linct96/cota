import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  CircleSlash,
  FolderOpen,
  RefreshCw,
  Terminal as TerminalIcon,
  TriangleAlert,
  Unlink,
} from 'lucide-react'
import { useWorkspace } from '@/state/workspace'
import { workspaceWorktree } from '@/state/workspace/selectors'
import { TerminalWorkspace } from '@/features/terminal/components/TerminalWorkspace'
import { SourceControlDiff } from '@/features/source-control/components/SourceControlDiff'
import { FilePreview } from '@/features/files/components/FilePreview'
import { SourceControlChanges } from '@/features/source-control/components/SourceControlChanges'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { cn } from '@/lib/utils'
import { MAX_TERMINALS } from '../../../../shared/contracts'
import { formatShortcut, shortcutBinding } from '../../../../shared/shortcuts'
import type { WorkspaceView } from './use-workspace-view'

export function WorkspaceStage({
  view,
  secondaryPageOpen,
  activeNavigation,
}: {
  view: WorkspaceView
  secondaryPageOpen: boolean
  activeNavigation: 'home' | 'settings' | 'agents'
}) {
  const [rescanning, setRescanning] = useState(false)
  const [rescanError, setRescanError] = useState<{ workspaceId: string; message: string }>()
  const state = useWorkspace(
    useShallow((currentState) => ({
      selectedProject: currentState.selectedProject,
      openProject: currentState.openProject,
      removingWorkspace: currentState.removingWorkspace,
      creatingWorktree: currentState.creatingWorktree,
      removeWorkspace: currentState.removeWorkspace,
      refreshWorktrees: currentState.refreshWorktrees,
      newTerminal: currentState.newTerminal,
      shortcuts: currentState.preferences.shortcuts,
      tabCount: currentState.tabs.length,
    })),
  )
  const {
    activeWorkspace,
    activeId,
    currentTabs,
    sourceControl,
    showingChanges,
    showingFile,
    activePinnedFile,
    activePinnedDiff,
    showingPreview,
    previewSelection,
    showingDiff,
    projects,
  } = view
  const {
    scanEntry,
    terminalWorktreeUnavailable,
    worktreeTerminalLimitReached,
    creationScanError,
  } = useWorkspace(
    useShallow((currentState) => {
      const entry = activeWorkspace ? workspaceWorktree(currentState, activeWorkspace) : undefined
      const worktreeReady = entry?.status === 'ready'
      const scanError = currentState.worktreeCreationScanError
      return {
        scanEntry: entry,
        creationScanError:
          scanError?.workspaceId === activeWorkspace?.id ? scanError?.message : undefined,
        terminalWorktreeUnavailable:
          activeWorkspace?.kind === 'git-worktree' &&
          !worktreeReady &&
          (currentState.terminalWorktreeErrorId === activeWorkspace.id || !!entry),
        worktreeTerminalLimitReached: worktreeReady && currentState.tabs.length >= MAX_TERMINALS,
      }
    }),
  )
  const activeRescanError =
    rescanError && rescanError.workspaceId === activeWorkspace?.id ? rescanError.message : undefined
  const worktreeStatus = scanEntry?.status
  const worktreeIssue = terminalWorktreeUnavailable
    ? worktreeStatus === 'missing'
      ? {
          tone: 'destructive' as const,
          icon: 'unlink' as const,
          title: 'Worktree 目录已失效',
          description: activeRescanError || scanEntry?.error || 'Worktree 目录不存在或已取消登记。',
          preferRescan: false,
        }
      : worktreeStatus === 'conflict'
        ? {
            tone: 'destructive' as const,
            icon: 'alert' as const,
            title: 'Worktree 身份冲突',
            description:
              activeRescanError ||
              scanEntry?.error ||
              '目标目录或仓库归属与登记不一致，无法直接删除。',
            preferRescan: false,
          }
        : {
            tone: 'warning' as const,
            icon: 'slash' as const,
            title: 'Worktree 暂时不可用',
            description:
              activeRescanError || scanEntry?.error || '暂时无法确认 Worktree 状态，请重新扫描。',
            preferRescan: true,
          }
    : creationScanError
      ? {
          tone: 'warning' as const,
          icon: 'alert' as const,
          title: 'Worktree 已创建，但状态扫描未完成',
          description: activeRescanError || creationScanError,
          preferRescan: true,
        }
      : undefined
  const terminalEmpty = !!state.selectedProject && !currentTabs.length
  const shortcutLabel = (id: string) =>
    formatShortcut(
      shortcutBinding(state.shortcuts, id, window.desktop.platform),
      window.desktop.platform,
    )

  async function handleRescan() {
    if (!activeWorkspace || rescanning || state.removingWorkspace || state.creatingWorktree) return
    setRescanning(true)
    setRescanError(undefined)
    try {
      await state.refreshWorktrees(activeWorkspace.projectPath)
    } catch (cause) {
      setRescanError({
        workspaceId: activeWorkspace.id,
        message: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      setRescanning(false)
    }
  }

  return (
    <main
      className="terminal-workspace flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label={showingDiff ? (showingFile ? '文件预览工作区' : '变更审阅工作区') : '终端工作区'}
    >
      {sourceControl.changesOpen && activeWorkspace && (
        <div
          className={cn(
            'source-control-changes-stage min-h-0 min-w-0 flex-1 flex-col',
            showingChanges ? 'flex' : 'hidden',
          )}
        >
          <SourceControlChanges
            key={activeWorkspace.id}
            workspace={activeWorkspace}
            active={!secondaryPageOpen && showingChanges}
          />
        </div>
      )}
      {activeWorkspace && showingFile && (
        <FilePreview
          key={`${activeWorkspace.id}:${showingFile}`}
          workspace={activeWorkspace}
          path={showingFile}
          pinned={!!activePinnedFile}
          active={!secondaryPageOpen}
        />
      )}
      {activeWorkspace && (activePinnedDiff || (showingPreview && previewSelection)) && (
        <SourceControlDiff
          key={activeWorkspace.id}
          workspace={activeWorkspace}
          active={!secondaryPageOpen}
        />
      )}
      <div
        className={cn(
          'terminal-stage-container grid grid-cols-1 grid-rows-1 min-h-0 flex-1 overflow-hidden',
          showingDiff && 'hidden',
        )}
      >
        <TerminalWorkspace
          activeId={activeId}
          visible={!secondaryPageOpen && !showingDiff && activeNavigation === 'home'}
        />
        {!state.selectedProject && (
          <Empty className="workspace-empty-state col-start-1 row-start-1 size-full rounded-none p-8">
            <EmptyHeader className="workspace-empty-content">
              <EmptyMedia variant="icon" className="workspace-empty-media">
                <FolderOpen
                  className="workspace-empty-icon text-app-muted-foreground"
                  aria-hidden="true"
                />
              </EmptyMedia>
              <EmptyTitle className="workspace-empty-title">
                {projects.length ? '未选择工作区' : '没有打开的项目'}
              </EmptyTitle>
              <EmptyDescription className="workspace-empty-desc text-app-muted-foreground">
                {projects.length ? '从左侧选择工作区，或打开新项目。' : '从左侧选择项目开始使用。'}
              </EmptyDescription>
            </EmptyHeader>
            <Button
              variant="outline"
              size="sm"
              className="workspace-empty-action"
              onClick={() => {
                void state.openProject()
              }}
            >
              打开项目 ({shortcutLabel('open-folder')})
            </Button>
          </Empty>
        )}
        {terminalEmpty && (
          <Empty className="terminal-empty-state col-start-1 row-start-1 size-full rounded-none p-8">
            <EmptyHeader className="terminal-empty-content">
              <EmptyMedia
                variant="icon"
                className="terminal-empty-media"
                data-tone={worktreeIssue?.tone}
              >
                {worktreeIssue?.icon === 'unlink' ? (
                  <Unlink className="terminal-empty-icon" aria-hidden="true" />
                ) : worktreeIssue?.icon === 'alert' ? (
                  <TriangleAlert className="terminal-empty-icon" aria-hidden="true" />
                ) : worktreeIssue?.icon === 'slash' ? (
                  <CircleSlash className="terminal-empty-icon" aria-hidden="true" />
                ) : (
                  <TerminalIcon
                    className="terminal-empty-icon text-app-muted-foreground"
                    aria-hidden="true"
                  />
                )}
              </EmptyMedia>
              <EmptyTitle
                className={cn(
                  'terminal-empty-title',
                  worktreeIssue?.tone === 'destructive' && 'text-destructive',
                )}
                role={worktreeIssue ? 'alert' : undefined}
              >
                {worktreeIssue?.title ||
                  (worktreeTerminalLimitReached ? '终端已达上限' : '当前工作区没有运行中的终端')}
              </EmptyTitle>
              {worktreeIssue && (
                <EmptyDescription className="terminal-empty-scan-error min-w-0 wrap-anywhere">
                  {worktreeIssue.description}
                </EmptyDescription>
              )}
              {worktreeTerminalLimitReached && !worktreeIssue && (
                <EmptyDescription className="terminal-empty-limit-description tabular-nums">
                  Worktree 已就绪（{state.tabCount} / {MAX_TERMINALS}），关闭一个标签后可新建终端。
                </EmptyDescription>
              )}
            </EmptyHeader>
            {worktreeIssue && activeWorkspace ? (
              <EmptyContent className="terminal-empty-actions flex-row justify-center gap-2">
                <Button
                  variant={worktreeIssue.preferRescan ? 'default' : 'outline'}
                  size="sm"
                  className="terminal-empty-rescan-worktree"
                  disabled={rescanning || !!state.removingWorkspace || state.creatingWorktree}
                  onClick={() => void handleRescan()}
                >
                  <RefreshCw
                    className={cn(
                      'terminal-empty-rescan-icon',
                      rescanning && 'motion-safe:animate-spin',
                    )}
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                  {rescanning ? '扫描中…' : '重新扫描'}
                </Button>
                {terminalWorktreeUnavailable && (
                  <Button
                    variant={worktreeIssue.preferRescan ? 'outline' : 'destructive'}
                    size="sm"
                    className="terminal-empty-remove-workspace"
                    disabled={rescanning || !!state.removingWorkspace || state.creatingWorktree}
                    onClick={() => void state.removeWorkspace(activeWorkspace.id, 'unlink')}
                  >
                    移除工作区
                  </Button>
                )}
              </EmptyContent>
            ) : (
              !worktreeTerminalLimitReached && (
                <Button
                  variant="outline"
                  size="sm"
                  className="terminal-empty-action"
                  disabled={!!state.removingWorkspace}
                  onClick={() => state.newTerminal()}
                >
                  新建终端 ({shortcutLabel('new-terminal')})
                </Button>
              )
            )}
          </Empty>
        )}
      </div>
    </main>
  )
}
