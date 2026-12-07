import { memo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { CircleSlash, Lock, Pencil, RefreshCw, Trash2, TriangleAlert, Unlink } from 'lucide-react'
import { currentWorkspace, useWorkspace } from '@/state/workspace'
import { useLeftPanel } from '@/state/left-panel-store'
import type { ProjectWorkspace, WorktreeState } from '../../../../../shared/contracts'
import { AgentMenu } from '@/features/agents/components/AgentMenu'
import { DotStatus } from '@/components/DotStatus'
import { workspaceTerminalSummary } from '@/features/agents/lib/agent-status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { cn, folderName } from '@/lib/utils'
import type { RefObject } from 'react'
import type { ProjectSidebarActions } from './project-sidebar-actions'
import { WorkspaceAgentActions } from './WorkspaceAgentActions'

function worktreeStatusBadge(scanEntry: WorktreeState | undefined) {
  if (!scanEntry) return undefined
  if (scanEntry.status === 'ready') {
    if (!scanEntry.worktree?.locked) return undefined
    const reason = scanEntry.worktree.lockReason?.trim()
    return {
      variant: 'warning' as const,
      tone: 'warning' as const,
      icon: 'lock' as const,
      label: '已锁定',
      fallbackTitle: reason ? `Worktree 已锁定：${reason}` : 'Worktree 已锁定',
    }
  }
  if (scanEntry.status === 'missing') {
    return {
      variant: 'destructive' as const,
      tone: 'destructive' as const,
      icon: 'unlink' as const,
      label: '已失效',
      fallbackTitle: 'Worktree 目录不存在',
    }
  }
  if (scanEntry.status === 'conflict') {
    return {
      variant: 'destructive' as const,
      tone: 'destructive' as const,
      icon: 'alert' as const,
      label: '已冲突',
      fallbackTitle: 'Worktree 存在冲突',
    }
  }
  if (scanEntry.status === 'unavailable') {
    return {
      variant: 'warning' as const,
      tone: 'warning' as const,
      icon: 'slash' as const,
      label: '不可用',
      fallbackTitle: 'Worktree 暂时不可用',
    }
  }
  return {
    variant: 'secondary' as const,
    tone: 'neutral' as const,
    icon: null,
    label: scanEntry.status,
    fallbackTitle: undefined,
  }
}

export const WorkspaceItem = memo(function WorkspaceItem({
  workspace,
  projectBranch,
  homeActive,
  actions,
  menuTrigger,
}: {
  workspace: ProjectWorkspace
  projectBranch?: string | null
  homeActive: boolean
  actions: ProjectSidebarActions
  menuTrigger: RefObject<HTMLElement | null>
}) {
  const state = useWorkspace(
    useShallow((currentState) => ({
      selectedProject: currentState.selectedProject,
      workspaceId: currentWorkspace(currentState)?.id,
      scanEntry:
        workspace.kind === 'git-worktree'
          ? currentState.worktreeScans[workspace.projectPath]?.entries.find(
              (entry) => entry.record.id === workspace.worktreeId,
            )
          : undefined,
      removingWorkspace: currentState.removingWorkspace,
      canRemove:
        workspace.kind === 'git-worktree' ||
        currentState.workspaces.some(
          (entry) =>
            entry.projectPath === workspace.projectPath &&
            entry.kind === 'local' &&
            entry.id !== workspace.id,
        ),
      ready: currentState.ready,
      creatingWorktree: currentState.creatingWorktree,
      selectProject: currentState.selectProject,
      refreshWorktrees: currentState.refreshWorktrees,
    })),
  )
  const agentsOpen = useLeftPanel((currentState) => currentState.agentsOpen)
  const path = workspace.projectPath
  const workspaceId = state.workspaceId
  const isSelected = path === state.selectedProject && workspace.id === workspaceId
  const scanEntry = state.scanEntry
  const worktreeMissing = scanEntry?.status === 'missing'
  const worktreeConflict = scanEntry?.status === 'conflict'
  const worktreeUnlinkOnly = worktreeMissing || worktreeConflict
  const worktreeAbnormal = workspace.kind === 'git-worktree' && scanEntry?.status !== 'ready'
  const worktreeBadge =
    workspace.kind === 'git-worktree' ? worktreeStatusBadge(scanEntry) : undefined
  const worktree = scanEntry?.worktree
  const branch =
    workspace.kind === 'local'
      ? projectBranch
      : worktree?.branch || (worktree?.head ? `detached ${worktree.head.slice(0, 8)}` : undefined)
  const workspaceTabs = useWorkspace(
    useShallow((currentState) =>
      currentState.tabs.filter((tab) => tab.workspaceId === workspace.id),
    ),
  )
  const hasTerminals = workspaceTabs.length > 0

  const terminalSummary = workspaceTerminalSummary(workspaceTabs)
  return (
    <ContextMenu key={workspace.id} disabled={!!state.removingWorkspace}>
      <ContextMenuTrigger
        className={cn(
          'project-item group relative isolate ml-2 flex flex-col items-stretch rounded-md transition-colors',
          isSelected
            ? 'project-item-active bg-sidebar-accent text-sidebar-accent-foreground'
            : 'project-item-inactive text-app-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        )}
        onContextMenu={(event) => {
          actions.rememberMenuTrigger(
            event.currentTarget.querySelector<HTMLButtonElement>('.project-item-button'),
          )
        }}
      >
        <Button
          variant="ghost"
          disabled={!!state.removingWorkspace}
          data-active={isSelected}
          aria-label={`${folderName(path)} ${workspace.name}${workspace.kind === 'git-worktree' ? '，Git Worktree' : ''}${worktreeBadge ? `，${worktreeBadge.label}` : ''}，${hasTerminals ? '有终端' : '无终端'}${terminalSummary ? `，${terminalSummary.description}` : ''}${branch ? `，分支 ${branch}` : ''}`}
          aria-current={isSelected ? 'page' : undefined}
          aria-haspopup="menu"
          className={cn(
            'project-item-button grid h-auto min-h-9 min-w-0 flex-1 content-center gap-x-2 gap-y-0 border-0 px-2 py-2 text-left text-inherit hover:bg-transparent hover:text-inherit focus-visible:ring-0 dark:hover:bg-transparent',
            worktreeBadge
              ? 'grid-cols-[auto_minmax(0,1fr)_auto]'
              : 'grid-cols-[auto_minmax(0,1fr)]',
          )}
          onClick={() => {
            void state.selectProject(path, workspace.id)
          }}
        >
          <span
            className="project-item-status flex size-3.5 items-center justify-center"
            aria-hidden="true"
          >
            <DotStatus
              state={
                terminalSummary && terminalSummary.state !== 'other'
                  ? terminalSummary.state
                  : hasTerminals
                    ? 'idle'
                    : 'empty'
              }
            />
          </span>
          <span
            className="project-item-name truncate"
            data-worktree-missing={worktreeMissing || undefined}
          >
            {workspace.name}
          </span>
          {worktreeBadge && (
            <Badge
              variant={worktreeBadge.variant}
              data-worktree-tone={worktreeBadge.tone}
              className="project-item-worktree-status"
              title={scanEntry?.error || worktreeBadge.fallbackTitle}
            >
              {worktreeBadge.icon === 'unlink' && (
                <Unlink className="project-item-worktree-status-icon size-2.5" aria-hidden="true" />
              )}
              {worktreeBadge.icon === 'alert' && (
                <TriangleAlert
                  className="project-item-worktree-status-icon size-2.5"
                  aria-hidden="true"
                />
              )}
              {worktreeBadge.icon === 'slash' && (
                <CircleSlash
                  className="project-item-worktree-status-icon size-2.5"
                  aria-hidden="true"
                />
              )}
              {worktreeBadge.icon === 'lock' && (
                <Lock className="project-item-worktree-status-icon size-2.5" aria-hidden="true" />
              )}
              <span className="project-item-worktree-status-label">{worktreeBadge.label}</span>
            </Badge>
          )}
          {branch && (
            <span
              className="project-item-branch col-[2/-1] truncate text-xs leading-4 font-normal text-app-muted-foreground"
              title={branch}
            >
              {branch}
            </span>
          )}
        </Button>
        {!agentsOpen && (
          <WorkspaceAgentActions
            workspace={workspace}
            isSelected={isSelected}
            homeActive={homeActive}
          />
        )}
      </ContextMenuTrigger>
      <ContextMenuContent
        finalFocus={() => menuTrigger.current}
        aria-label={`${folderName(path)} ${workspace.name} 操作菜单`}
        className="project-dropdown-menu"
      >
        <ContextMenuGroup className="project-menu-actions">
          {worktreeAbnormal && (
            <ContextMenuItem
              disabled={!state.ready || !!state.removingWorkspace || state.creatingWorktree}
              className="workspace-rescan-item"
              onClick={() => void state.refreshWorktrees(path).catch(console.error)}
            >
              <RefreshCw className="workspace-rescan-icon" />
              <span className="workspace-rescan-label">重新扫描</span>
            </ContextMenuItem>
          )}
          {!worktreeMissing && (
            <>
              <AgentMenu
                workspaceId={workspace.id}
                disabled={
                  !state.ready ||
                  state.creatingWorktree ||
                  !!state.removingWorkspace ||
                  (workspace.kind === 'git-worktree' && scanEntry?.status !== 'ready')
                }
              />
              <ContextMenuItem
                disabled={!!state.removingWorkspace}
                className="workspace-edit-item"
                onClick={() => actions.editWorkspace(workspace, scanEntry, menuTrigger.current)}
              >
                <Pencil className="workspace-edit-icon" />
                <span className="workspace-edit-label">编辑</span>
              </ContextMenuItem>
            </>
          )}
          <ContextMenuItem
            variant="destructive"
            title={
              worktreeUnlinkOnly || workspace.kind === 'git-worktree'
                ? undefined
                : state.canRemove
                  ? '仅删除此工作区并结束其终端，不影响其他工作区或本地文件'
                  : '每个项目至少保留一个基础工作区'
            }
            disabled={!state.canRemove || !!state.removingWorkspace || state.creatingWorktree}
            className="workspace-delete-item"
            onClick={() =>
              actions.removeWorkspace(workspace, worktreeUnlinkOnly ? 'unlink' : undefined)
            }
          >
            <Trash2 className="workspace-delete-icon" />
            <span className="workspace-delete-label">
              {worktreeUnlinkOnly
                ? '移除工作区'
                : workspace.kind === 'git-worktree'
                  ? '删除工作树'
                  : '删除工作区'}
            </span>
          </ContextMenuItem>
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  )
})
