import type { TerminalLayout } from '../../../../shared/terminal-layout'
import type {
  AgentProvider,
  AgentSession,
  AgentUpdate,
  CreateWorktreeRequest,
  CreateWorktreeResult,
  Preferences,
  ProjectWorkspace,
  QuickCommand,
  ShellActivity,
  Shortcut,
  TerminalSession,
  WorkspaceOpener,
  WorktreeRecord,
  WorktreeRemovalCheck,
  WorktreeRemovalFailure,
  WorktreeRemovalSnapshot,
  WorktreeRemovalStrategy,
  WorktreeScan,
} from '../../../../shared/contracts'
import type { GitDiffSelection } from '../../../../shared/source-control'
import type { ProjectGrouping, ProjectGroupingChange } from '../../../../shared/project-groups'

export interface TerminalTab {
  id: string
  projectPath: string
  workspaceId: string
  title: string
  kind?: 'shell' | 'agent'
  provider?: AgentProvider
  launchId?: string
  agent?: AgentSession
  agentRevision?: number
  cwd?: string
  status: 'starting' | 'running' | 'exited' | 'error'
  shellActivity?: ShellActivity
  // shortcut: 完成未读仅保留在 Renderer；需要跨应用重启恢复时再迁移到 Host。
  shellUnread?: boolean
  exitCode?: number
  error?: string
  viewError?: string
  // shortcut: 连接失败已读仅保留在 Renderer；需要跨应用重启恢复时再迁移到 Host。
  errorRead?: boolean
  startupCommand?: string
  closingStatus?: TerminalTab['status']
}

export interface WorktreeRemovalSession {
  id: string
  name?: string
  path?: string
  projectPath?: string
  phase: 'inspecting' | 'confirm' | 'executing' | 'escalate' | 'failed' | 'warning'
  executingAction?: WorktreeRemovalStrategy
  check?: WorktreeRemovalCheck
  snapshot?: WorktreeRemovalSnapshot
  failure?: WorktreeRemovalFailure & { operationId?: string }
  warning?: { message: string; operationId?: string }
}

export interface WorkspaceState {
  bootstrapError?: string
  ready: boolean
  layoutLoaded: boolean
  layoutFrozen: boolean
  projects: string[]
  projectGrouping: ProjectGrouping
  updatingProjectGrouping: boolean
  projectOpenError?: string
  changeProjectGrouping: (change: ProjectGroupingChange) => Promise<void>
  selectedProject?: string
  workspaces: ProjectWorkspace[]
  selectedWorkspaces: Record<string, string>
  removingWorkspace?: string
  preferences: Preferences
  workspaceOpeners: WorkspaceOpener[]
  refreshWorkspaceOpeners: () => Promise<void>
  tabs: TerminalTab[]
  terminalLayouts: TerminalLayout[]
  maximizedTerminalId?: string
  closingTerminalTabs: string[]
  pendingAgentUpdates: Partial<
    Record<string, Exclude<AgentUpdate, { type: 'disconnected' | 'connected' }>>
  >
  agentConnectionLost: boolean
  visibleTerminal?: string
  receiveAgent: (event: AgentUpdate) => void
  setVisibleTerminal: (id?: string) => void
  activeTabs: Record<string, string>
  focusVersion: number
  worktreeRecords: WorktreeRecord[]
  worktreeScans: Partial<Record<string, WorktreeScan>>
  worktreeRemoval?: WorktreeRemovalSession
  terminalWorktreeErrorId?: string
  worktreeCreationScanError?: { workspaceId: string; projectPath: string; message: string }
  orphanSessions: TerminalSession[]
  creatingWorktree: boolean
  createGitWorktree: (
    input: CreateWorktreeRequest & { planId: string },
  ) => Promise<CreateWorktreeResult>
  refreshWorktrees: (path: string) => Promise<WorktreeScan | undefined>
  openWorktreeRemoval: (id: string) => Promise<void>
  executeWorktreeRemoval: (strategy: WorktreeRemovalStrategy) => Promise<boolean>
  closeWorktreeRemoval: () => void
  bootstrap: () => Promise<void>
  openProject: (groupId?: string) => Promise<void>
  selectProject: (path: string, workspaceId?: string) => Promise<boolean>
  newWorkspace: (path: string, name?: string) => Promise<boolean>
  renameWorkspace: (id: string, name: string) => boolean
  removeWorkspace: (id: string) => Promise<boolean>
  removeProject: (path: string) => Promise<boolean>
  newTerminal: (
    provider?: AgentProvider,
    workspaceId?: string,
    command?: QuickCommand,
  ) => string | undefined
  recentQuickCommands: Record<string, string>
  runQuickCommand: (id: string, workspaceId: string) => void
  splitTerminal: (id: string, direction?: 'horizontal' | 'vertical') => void
  swapTerminalPanes: (source: string, target: string) => boolean
  resizeTerminalSplit: (id: string, ratio: number) => void
  reopenTab: () => void
  selectTab: (id: string) => void
  selectWorkspaceTab: (workspaceId: string, key: string) => void
  closeWorkspaceTab: (workspaceId: string, key: string) => void
  reorderTab: (workspaceId: string, id: string, toIndex: number) => void
  updateTab: (id: string, value: Partial<TerminalTab>) => void
  reportTerminalViewError: (id: string, viewError: string) => void
  closeTab: (id?: string) => Promise<void>
  closePane: (id: string, remember?: boolean) => Promise<void>
  savePreferences: (value: Preferences) => Promise<void>
  openDiff: (workspaceId: string, selection: GitDiffSelection) => void
  openFile: (workspaceId: string, path: string) => void
  shortcut: (value: Exclude<Shortcut, 'settings'>) => void
}
