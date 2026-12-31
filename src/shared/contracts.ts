import type { CodeHostingAPI, HostingFailure, PendingHostedReview } from './code-hosting'
import type { WorktreeSetupRule } from './worktree-setup'
import type { WorkspacePortSnapshot } from './workspace-ports'
import type {
  FileAction,
  FileActionResult,
  FileEntry,
  FilePreview,
  FileWatchEvent,
} from './file-explorer'
import type { CommitMessageRequest, CommitMessageResult } from './commit-message'
import { DEFAULT_TERMINAL_APPEARANCE } from './terminal-appearance'
import type { TerminalAppearance } from './terminal-appearance'
import type { ShortcutBindings } from './shortcuts'
import type { NotificationSound } from './notification-sounds'
import {
  DEFAULT_DARK_THEME,
  DEFAULT_INTERFACE_COLORS,
  DEFAULT_LIGHT_THEME,
} from './interface-colors'
import type { DarkThemePreset, InterfaceColors, LightThemePreset } from './interface-colors'
import type {
  GitCompareRequest,
  GitComparison,
  GitDiff,
  GitDiffSelection,
  GitFailureDetails,
  GitHistory,
  GitHistoryRequest,
  GitMutation,
  GitStatus,
} from './source-control'
import type { ProjectGrouping, ProjectGroupingChange } from './project-groups'
import type {
  AgentCliCache,
  AgentCliInstallEvent,
  AgentCliInstallResult,
  AgentCliInstallRun,
  AgentCliInstallTerminal,
  AgentCliStatus,
} from './agent-cli'
import type { TerminalLayout } from './terminal-layout'
import { DEFAULT_USAGE_REFRESH_SETTINGS } from './accounts'
import type { AccountsAPI, UsageRefreshSettings } from './accounts'
import type { UsageAnalyticsAPI } from './usage-analytics'
import type { GitBranchTarget, GitBranchView } from './git-branches'

export interface WorkspaceOpener {
  id: string
  name: string
  command: string
  arguments: string
}

export interface QuickCommand {
  id: string
  name: string
  command: string
  scope: { type: 'global' } | { type: 'project'; projectPath: string }
}

export type TerminalGpuAcceleration = 'auto' | 'on' | 'off'
export type ThemePreference = 'system' | 'light' | 'dark'
export type FileIconTheme = 'default' | 'material'
export type TurnCompleteNotification = 'never' | 'unfocused' | 'always'

export interface FileExplorerPreferences {
  showIgnored: boolean
  followSymlinks: boolean
}

export interface Preferences {
  theme: ThemePreference
  lightTheme: LightThemePreset
  darkTheme: DarkThemePreset
  notificationsEnabled: boolean
  notificationSound: NotificationSound
  turnCompleteNotification: TurnCompleteNotification
  interfaceColors: InterfaceColors
  terminalAppearance: TerminalAppearance
  fileExplorer: FileExplorerPreferences
  fileIconTheme: FileIconTheme
  shortcuts: ShortcutBindings
  commitMessagePrompt?: string
  terminalGpuAcceleration: TerminalGpuAcceleration
  preventSleep: boolean
  reusePreviewTabs: boolean
  confirmCloseRunningTerminal: boolean
  usageRefresh: UsageRefreshSettings
  shellName: string | null
  shellPath: string | null
  scrollback: number
  openWith: WorkspaceOpener[]
  quickCommands: QuickCommand[]
  preferredOpenerId?: string
}

export interface AppConfig {
  projects: string[]
  projectGrouping?: ProjectGrouping
  preferences: Preferences
  layout?: WorkspaceLayout
  worktreeRecords: WorktreeRecord[]
  worktreeNameHistory?: Record<string, string[]>
  worktreeSetups?: Record<string, WorktreeSetupRule[]>
  codeHostingPendingCreates?: (string | PendingHostedReview)[]
}

export type WorktreeErrorCode =
  | 'NOT_GIT_REPO'
  | 'GIT_UNAVAILABLE'
  | 'REPOSITORY_UNAVAILABLE'
  | 'UNSUPPORTED_REPOSITORY'
  | 'INVALID_INPUT'
  | 'INVALID_BRANCH_NAME'
  | 'BRANCH_EXISTS'
  | 'BASE_REF_NOT_FOUND'
  | 'PATH_CONFLICT'
  | 'WORKTREE_LOCKED'
  | 'GIT_COMMAND_FAILED'
  | 'CONFIG_PERSIST_FAILED'
  | 'REMOVAL_BLOCKED'

export interface WorktreeFailureDetails {
  git?: GitFailureDetails
  operationId?: string
  path?: string
  gitState?: 'created' | 'not-created' | 'removed' | 'unknown'
  worktrees?: GitWorktreeInfo[]
}

export type Result<T> =
  | { ok: true; value: T }
  | {
      ok: false
      error: string
      code?: WorktreeErrorCode
      details?: WorktreeFailureDetails
      hostingFailure?: HostingFailure
    }
export type Shortcut =
  | 'open-folder'
  | 'new-terminal'
  | 'split-terminal'
  | 'split-terminal-down'
  | 'reopen-tab'
  | 'close-terminal'
  | 'settings'
  | 'toggle-right-panel'
  | `tab-${number}`
export type ShellActivity = 'unknown' | 'idle' | 'running'
export type TerminalHostEvent = 'connected' | 'reconnecting' | 'disconnected' | 'resumed'

export type TerminalEvent =
  | ((
      | { type: 'data'; id: string; data: string }
      | { type: 'activity'; id: string; activity: ShellActivity }
      | { type: 'exit'; id: string; exitCode: number; signal?: number }
      | { type: 'error'; id: string; error: string; viewDetached?: true }
    ) & { attachmentId: string })
  | { type: 'closing'; id: string; attachmentId?: string; closing: boolean }

export type WorkspaceKind = 'local' | 'git-worktree'

export type ProjectWorkspace = {
  id: string
  projectPath: string
  name: string
} & ({ kind: 'local'; worktreeId?: never } | { kind: 'git-worktree'; worktreeId: string })

export interface WorktreeRecord {
  id: string
  projectPath: string
  repoCommonDir: string
  repoId: string
  path: string
  origin: 'created' | 'linked'
  initialBranch?: string
  baseRef?: string
  registeredAt: string
}

export interface GitWorktreeInfo {
  path: string
  branch: string | null
  head: string
  isMain: boolean
  isBare: boolean
  locked: boolean
  lockReason?: string
  prunable: boolean
  prunableReason?: string
  managedByCota: boolean
  worktreeId?: string
}

export type GitRepositoryInfo =
  | {
      status: 'ready'
      projectPath: string
      rootPath: string
      repoCommonDir: string
      isBare: false
    }
  | {
      status: 'unsupported'
      projectPath: string
      repoCommonDir: string
      isBare: true
      error: string
      code: 'UNSUPPORTED_REPOSITORY'
    }
  | {
      status: 'nonGit' | 'gitUnavailable' | 'unavailable'
      projectPath: string
      error: string
      code: WorktreeErrorCode
    }

export interface WorktreeNameSuggestion {
  name: string
  branchPrefix: string
}

export interface CreateWorktreeInput {
  projectPath: string
  name: string
  branchName: string
  baseRef: string
}

export interface CreateWorktreeRequest extends CreateWorktreeInput {
  planId?: string
  setupRule?: WorktreeSetupRule
}

export interface CreateWorktreeResult {
  worktree: GitWorktreeInfo
  record: WorktreeRecord
  workspace: ProjectWorkspace
  setupError?: string
}

export interface WorktreePlan extends CreateWorktreeInput {
  id: string
  path: string
}

export type WorktreeStatus = 'ready' | 'missing' | 'unavailable' | 'conflict' | 'external'
export interface WorktreeState {
  record: WorktreeRecord
  status: WorktreeStatus
  worktree?: GitWorktreeInfo
  error?: string
}
export interface WorktreeScan {
  error?: string
  repository: GitRepositoryInfo
  entries: WorktreeState[]
  external: GitWorktreeInfo[]
}
export type RemovalBlocker =
  | 'UNMANAGED'
  | 'MAIN_WORKTREE'
  | 'MISSING_OR_UNKNOWN_PATH'
  | 'LOCKED'
  | 'PRUNABLE'
  | 'DIRTY'
  | 'UNTRACKED_FILES'
  | 'IGNORED_CONTENT'
  | 'POPULATED_SUBMODULE'
  | 'RUNNING_SESSIONS'
  | 'INITIALIZING'
  | 'GIT_UNAVAILABLE'
  | 'OWNERSHIP_MISMATCH'
export const REMOVAL_BLOCKER_LABELS: Record<RemovalBlocker, string> = {
  UNMANAGED: '并非 Cota 创建的目录',
  MAIN_WORKTREE: '主工作树不可删除',
  MISSING_OR_UNKNOWN_PATH: '目录缺失或无法确认',
  LOCKED: 'Worktree 已锁定',
  PRUNABLE: 'Git 元数据需要修复',
  DIRTY: '存在未提交修改',
  UNTRACKED_FILES: '存在未跟踪文件',
  IGNORED_CONTENT: '存在被忽略的文件',
  POPULATED_SUBMODULE: '存在已初始化的子模块',
  RUNNING_SESSIONS: '有关联运行中终端',
  INITIALIZING: '工作区正在初始化',
  GIT_UNAVAILABLE: 'Git 查询不可用',
  OWNERSHIP_MISMATCH: '路径或仓库归属不匹配',
}
export type WorktreeRemovalStrategy = 'git' | 'physical'
export type WorktreeRemovalFailureKind =
  | 'dirty_worktree'
  | 'snapshot_changed'
  | 'checkout_changed'
  | 'occupied'
  | 'git_remove_failed'
  | 'hard_blocked'
  | 'initializing'
  | 'config_persist_failed'

export interface WorktreeChangeEntry {
  path: string
  kind: 'dirty' | 'untracked' | 'ignored'
}

export interface WorktreeRemovalSnapshot {
  fingerprint: string
  head: string | null
  branch: string | null
  dirtyCount: number
  untrackedCount: number
  ignoredCount: number
  entries: WorktreeChangeEntry[]
}

export interface WorktreeCheckout {
  branch: string | null
  head: string
}

export interface WorktreeRemovalCheck {
  allowed: boolean
  worktreeId: string
  worktreePath: string
  currentBranch: string | null
  checkout: WorktreeCheckout | null
  branchMerged?: boolean
  managed: boolean
  blockers: RemovalBlocker[]
  liveTerminalIds: string[]
  snapshot?: WorktreeRemovalSnapshot
}

export interface RemoveWorktreeRequest {
  strategy?: WorktreeRemovalStrategy
  expectedCheckout: WorktreeCheckout | null
  expectedBranchMerged?: boolean
  expectedFingerprint?: string
}

export interface WorktreeRemovalFailure {
  kind: WorktreeRemovalFailureKind
  message: string
  blockers?: RemovalBlocker[]
  snapshot?: WorktreeRemovalSnapshot
  changedSinceSnapshot?: boolean
  terminalsClosed?: boolean
  directoryRemoved?: boolean
  canForceDelete?: boolean
}

export interface RemoveWorktreeResult {
  removed: boolean
  cancelled?: boolean
  strategy?: WorktreeRemovalStrategy
  branchRetained?: boolean
  warning?: string
  operationId: string
  failure?: WorktreeRemovalFailure
}

export const AGENT_PROVIDERS = {
  pi: { name: 'Pi', command: 'pi' },
  codex: { name: 'Codex', command: 'codex' },
  claude: { name: 'Claude Code', command: 'claude' },
  agy: { name: 'Antigravity', command: 'agy' },
} as const
export type AgentProvider = keyof typeof AGENT_PROVIDERS
export type TerminalLaunch =
  | { kind?: 'shell'; provider?: never; launchId?: never }
  | { kind: 'agent'; provider: AgentProvider; launchId: string }

export interface AgentAvailability {
  provider: AgentProvider
  executable?: string
  version?: string
  error?: string
}

export type AgentActivity =
  | 'unknown'
  | 'idle'
  | 'working'
  | 'needs-input'
  | 'completed'
  | 'failed'
  | 'interrupted'
export type AgentOutcome = 'success' | 'failure' | 'cancelled' | 'unknown'
export type AgentEventType =
  | 'session-started'
  | 'turn-started'
  | 'turn-active'
  | 'attention-required'
  | 'turn-ended'
  | 'turn-completed'
  | 'turn-failed'
  | 'turn-interrupted'
  | 'activity-unknown'
  | 'integration-unavailable'
  | 'session-ended'

export interface AgentLifecycleEvent {
  token: string
  terminalId: string
  launchId: string
  provider: AgentProvider
  eventId: string
  timestamp: number
  type: AgentEventType
  turnId?: string
  agentId?: string
  requestId?: string
  toolName?: string
  requestDone?: boolean
  waitingFor?: 'permission' | 'question'
  backgroundTasks?: { agentIds: string[]; otherCount: number }
}

export interface ManagedAgentEvent extends Omit<AgentLifecycleEvent, 'launchId'> {
  managed: true
  processId: number
  sessionId: string
}

export interface AgentHookStatus {
  provider: AgentProvider
  state: 'installed' | 'missing' | 'outdated' | 'conflict' | 'error'
  trust?: 'trusted' | 'untrusted' | 'unknown'
  paths: string[]
  detail: string
}

export type AgentUpdate =
  | { type: 'state'; session: AgentSession }
  | { type: 'removed'; terminalId: string; launchId: string; revision: number }
  | { type: 'disconnected' }
  | { type: 'connected' }

export interface AgentSession extends WorkspaceTarget {
  cwd: string
  terminalId: string
  launchId: string
  provider: AgentProvider
  runtimeState: 'starting' | 'running' | 'stopping' | 'exited' | 'error'
  activityState: AgentActivity
  outcome?: AgentOutcome
  workingChildren?: number
  waitingChildren?: number
  startedAt: string
  lastEventAt: string
  lastTurnId?: string
  eventSource: 'process' | 'pi-extension' | 'claude-hooks' | 'codex-hooks' | 'agy-hooks'
  observability: 'full' | 'partial' | 'unavailable'
  observabilityReason?: string
  revision: number
  unread: boolean
  exitCode?: number
}

export interface SavedTerminal extends WorkspaceTarget {
  id: string
  title: string
  kind?: 'shell' | 'agent'
  provider?: AgentProvider
}

export interface WorkspaceLayout {
  terminalLayouts?: TerminalLayout[]
  workspaces: ProjectWorkspace[]
  tabs: SavedTerminal[]
  selectedProject?: string
  selectedWorkspaces: Record<string, string>
  activeTabs: Record<string, string>
}

export interface TerminalBinding extends WorkspaceTarget {
  cwd: string
  workspaceKind: WorkspaceKind
  worktreeId?: string
  repoCommonDir?: string
}

export interface TerminalSession extends TerminalBinding {
  shellActivity?: ShellActivity
  id: string
  cols: number
  rows: number
  exited: boolean
  exitCode?: number
  kind?: 'shell' | 'agent'
  provider?: AgentProvider
  agent?: AgentSession
  agentRevision?: number
}

export interface AttachTerminal extends WorkspaceTarget {
  id: string
  attachmentId: string
}

export interface TerminalAttachment extends TerminalSession {
  snapshot: string
}

export interface WorkspaceTarget {
  projectPath: string
  workspaceId: string
}

export type CreateTerminal = WorkspaceTarget &
  TerminalLaunch & {
    id: string
    cols: number
    rows: number
    startupCommand?: string
  }

export interface AppExitProgress {
  title: string
  description: string
  keepSessions: boolean
}

export interface ConfirmationDetail {
  label?: string
  path?: string
}

export interface ConfirmationNotice {
  text: string
  tone?: 'warning' | 'neutral'
}

export interface ConfirmationRequest {
  id: string
  title: string
  description: string
  confirmLabel?: string
  confirmVariant?: 'default' | 'destructive'
  detail?: ConfirmationDetail
  notices?: ConfirmationNotice[]
}

export type GitWatchEvent = 'ready' | 'change' | 'unavailable'

export interface DesktopAPI {
  readonly system: {
    readonly homeDirectory: string
  }
  readonly initialAppearance: {
    theme: ThemePreference
    lightTheme?: LightThemePreset
    darkTheme?: DarkThemePreset
    interfaceColors?: InterfaceColors
  }
  readClipboard: () => Promise<Result<string>>
  writeClipboard: (text: string) => Promise<Result<void>>
  setShortcutRecording: (recording: boolean) => void
  setTerminalInputFocused: (focused: boolean) => void
  inspectAgentClis: (
    checkUpdates?: boolean,
    provider?: AgentProvider,
  ) => Promise<Result<AgentCliStatus[]>>
  openAgentCliInstallGuide: (provider: AgentProvider) => Promise<Result<void>>
  updateAgentCli: (provider: AgentProvider) => Promise<Result<AgentCliInstallResult | undefined>>
  cancelAgentCliUpdate: (provider: AgentProvider, id: string) => Promise<Result<void>>
  dismissAgentCliInstallLog: (provider: AgentProvider, id: string) => Promise<Result<void>>
  listAgentCliInstalls: () => Promise<Result<AgentCliInstallRun[]>>
  readAgentCliInstallTerminal: (
    provider: AgentProvider,
    attachmentId: string,
  ) => Promise<Result<AgentCliInstallTerminal | undefined>>
  detachAgentCliInstallTerminal: (
    provider: AgentProvider,
    attachmentId: string,
  ) => Promise<Result<void>>
  acknowledgeAgentCliInstallTerminal: (
    provider: AgentProvider,
    attachmentId: string,
    length: number,
  ) => Promise<Result<void>>
  writeAgentCliInstallTerminal: (
    id: string,
    data: string,
    encoding?: 'utf8' | 'binary',
  ) => Promise<Result<void>>
  resizeAgentCliInstallTerminal: (id: string, cols: number, rows: number) => Promise<Result<void>>
  onAgentCliInstall: (listener: (event: AgentCliInstallEvent) => void) => () => void
  readonly accounts: AccountsAPI
  readonly usageAnalytics: UsageAnalyticsAPI
  readonly codeHosting: CodeHostingAPI
  readonly platform: string
  bootstrap: () => Promise<
    Result<{
      config: AppConfig
      sessions: TerminalSession[]
      warning?: string
      worktreeScans?: Record<string, WorktreeScan>
    }>
  >
  saveLayout: (layout: WorkspaceLayout) => Promise<Result<void>>
  openProject: () => Promise<Result<ProjectWorkspace | null>>
  changeProjectGrouping: (change: ProjectGroupingChange) => Promise<Result<ProjectGrouping>>
  selectProject: (path: string) => Promise<Result<void>>
  inspectRepository: (path: string) => Promise<Result<GitRepositoryInfo>>
  listWorktrees: (path: string) => Promise<Result<GitWorktreeInfo[]>>
  listFiles: (target: WorkspaceTarget, path: string) => Promise<Result<FileEntry[]>>
  readFile: (target: WorkspaceTarget, path: string) => Promise<Result<FilePreview>>
  fileAction: (
    target: WorkspaceTarget,
    path: string,
    action: FileAction,
  ) => Promise<Result<FileActionResult>>
  watchFiles: (
    target: WorkspaceTarget,
    paths: string[],
    listener: (event: FileWatchEvent) => void,
  ) => () => void
  gitStatus: (target: WorkspaceTarget) => Promise<Result<GitStatus>>
  watchGit: (target: WorkspaceTarget, listener: (event: GitWatchEvent) => void) => () => void
  gitDiff: (target: WorkspaceTarget, file: GitDiffSelection) => Promise<Result<GitDiff>>
  gitBranches: (
    target: GitBranchTarget,
    subscriptionId: string,
    force?: boolean,
  ) => Promise<Result<GitBranchView>>
  releaseGitBranches: (subscriptionId: string) => Promise<Result<void>>
  onGitBranchesChanged: (listener: (repositoryId: string) => void) => () => void
  gitHistory: (target: WorkspaceTarget, request?: GitHistoryRequest) => Promise<Result<GitHistory>>
  gitCompare: (
    target: WorkspaceTarget,
    request: GitCompareRequest,
  ) => Promise<Result<GitComparison>>
  gitMutate: (input: GitMutation) => Promise<Result<boolean>>
  generateCommitMessage: (input: CommitMessageRequest) => Promise<Result<CommitMessageResult>>
  cancelCommitMessage: (input: WorkspaceTarget & { requestId: string }) => Promise<Result<void>>
  planGitWorktree: (input: CreateWorktreeInput) => Promise<Result<WorktreePlan>>
  suggestWorktreeName: (path: string) => Promise<Result<WorktreeNameSuggestion>>
  scanWorktrees: (path: string) => Promise<Result<WorktreeScan>>
  createGitWorktree: (input: CreateWorktreeRequest) => Promise<Result<CreateWorktreeResult>>
  linkGitWorktree: (path: string, worktreePath: string) => Promise<Result<CreateWorktreeResult>>
  inspectWorktreeRemoval: (id: string) => Promise<Result<WorktreeRemovalCheck>>
  removeGitWorktree: (
    id: string,
    request: RemoveWorktreeRequest,
  ) => Promise<Result<RemoveWorktreeResult>>
  worktreeSetupConfig: (projectPath: string) => Promise<Result<WorktreeSetupRule[]>>
  saveWorktreeSetupConfig: (
    projectPath: string,
    value: WorktreeSetupRule[],
  ) => Promise<Result<void>>
  workspacePath: (target: WorkspaceTarget) => Promise<Result<string>>
  listWorkspaceOpeners: () => Promise<Result<WorkspaceOpener[]>>
  getWorkspaceOpenerIcons: (ids: string[]) => Promise<Result<Record<string, string>>>
  openWorkspaceWith: (path: string | WorkspaceTarget, openerId: string) => Promise<Result<void>>
  removeWorkspace: (target: WorkspaceTarget) => Promise<Result<boolean>>
  removeProject: (path: string) => Promise<Result<boolean>>
  getDefaultShell: () => Promise<Result<string>>
  savePreferences: (preferences: Preferences) => Promise<Result<Preferences>>
  sendTestNotification: () => Promise<Result<void>>
  openNotificationSettings: () => Promise<Result<void>>
  chooseNotificationSound: () => Promise<Result<{ path: string } | null>>
  onNotificationSound: (listener: (source: string) => void) => () => void
  onWarning: (listener: (message: string) => void) => () => void
  readAgentClis: () => Promise<Result<AgentCliCache>>
  onAgentClis: (listener: (cache: AgentCliCache) => void) => () => void
  detectAgentHooks: (provider?: AgentProvider) => Promise<Result<AgentHookStatus[]>>
  installAgentHook: (provider: AgentProvider) => Promise<Result<AgentHookStatus | null>>
  trustAgentHook: (provider: AgentProvider) => Promise<Result<AgentHookStatus | null>>
  uninstallAgentHook: (provider: AgentProvider) => Promise<Result<AgentHookStatus | null>>
  readAgent: (id: string, launchId: string, revision: number) => Promise<Result<void>>
  setVisibleTerminal: (id?: string) => Promise<Result<void>>
  onAgentFocus: (
    listener: (target: Pick<AgentSession, 'terminalId' | 'launchId'>) => void,
  ) => () => void
  onAgent: (listener: (event: AgentUpdate) => void) => () => void
  createTerminal: (options: CreateTerminal) => Promise<Result<void>>
  attachTerminal: (options: AttachTerminal) => Promise<Result<TerminalAttachment>>
  terminalHostState: () => Promise<Result<Exclude<TerminalHostEvent, 'resumed'>>>
  retryTerminalHost: () => Promise<Result<void>>
  onTerminalHost: (listener: (event: TerminalHostEvent) => void) => () => void
  detachTerminal: (id: string, attachmentId: string) => Promise<Result<void>>
  writeTerminal: (id: string, data: string, encoding?: 'utf8' | 'binary') => Promise<Result<void>>
  openTerminalLink: (url: string) => Promise<Result<void>>
  resizeTerminal: (id: string, cols: number, rows: number) => Promise<Result<void>>
  acknowledge: (id: string, attachmentId: string, length: number) => void
  closeTerminal: (id: string) => Promise<Result<boolean>>
  scanWorkspacePorts: (target: WorkspaceTarget) => Promise<Result<WorkspacePortSnapshot>>
  stopWorkspacePort: (target: WorkspaceTarget, id: string) => Promise<Result<boolean>>
  openWorkspacePort: (target: WorkspaceTarget, id: string) => Promise<Result<void>>
  minimizeWindow: () => void
  toggleMaximizeWindow: () => void
  isWindowMaximized: () => Promise<Result<boolean>>
  onWindowMaximized: (listener: (maximized: boolean) => void) => () => void
  closeWindow: () => void
  forceExitApp: () => Promise<Result<void>>
  respondToConfirmation: (id: string, confirmed: boolean) => Promise<Result<void>>
  onConfirmation: (listener: (request: ConfirmationRequest) => void) => () => void
  onExitProgress: (listener: (progress: AppExitProgress | null) => void) => () => void
  onExitLayoutRequest: (listener: () => WorkspaceLayout | undefined) => () => void
  onTerminal: (id: string, listener: (event: TerminalEvent) => void) => () => void
  onShortcut: (listener: (shortcut: Shortcut) => void) => () => void
}

export const MAX_TERMINALS = 50
export const DEFAULT_CONFIG: AppConfig = {
  projects: [],
  worktreeRecords: [],
  preferences: {
    theme: 'system',
    lightTheme: DEFAULT_LIGHT_THEME,
    darkTheme: DEFAULT_DARK_THEME,
    notificationsEnabled: true,
    notificationSound: 'system',
    turnCompleteNotification: 'unfocused',
    interfaceColors: DEFAULT_INTERFACE_COLORS,
    terminalAppearance: DEFAULT_TERMINAL_APPEARANCE,
    fileExplorer: { showIgnored: true, followSymlinks: true },
    fileIconTheme: 'default',
    shortcuts: {},
    commitMessagePrompt: '',
    terminalGpuAcceleration: 'auto',
    preventSleep: true,
    reusePreviewTabs: true,
    confirmCloseRunningTerminal: true,
    usageRefresh: DEFAULT_USAGE_REFRESH_SETTINGS,
    shellName: null,
    shellPath: null,
    scrollback: 5000,
    // The system file manager is a built-in action on every platform.
    openWith: [],
    quickCommands: [],
  },
}

export class ResultError extends Error {
  readonly code?: WorktreeErrorCode
  readonly details?: WorktreeFailureDetails

  constructor(result: Extract<Result<unknown>, { ok: false }>) {
    super(
      [
        result.error,
        result.details?.path && `目录：${result.details.path}`,
        result.details?.operationId && `操作：${result.details.operationId}`,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    this.code = result.code
    this.details = result.details
  }
}

export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new ResultError(result)
  return result.value
}
