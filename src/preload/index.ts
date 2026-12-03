import { contextBridge, ipcRenderer } from 'electron'
import type { FileWatchEvent } from '../shared/file-explorer'
import type {
  AgentSession,
  AgentUpdate,
  AppExitProgress,
  ConfirmationRequest,
  DesktopAPI,
  GitWatchEvent,
  Result,
  Shortcut,
  TerminalEvent,
  TerminalHostEvent,
} from '../shared/contracts'
import type { AgentCliCache, AgentCliInstallEvent } from '../shared/agent-cli'
import type { AccountOAuthProgress, AccountUsageRefreshStatus } from '../shared/accounts'
import { darkThemePresetSchema, lightThemePresetSchema } from '../shared/interface-colors'

function initialTheme(): DesktopAPI['initialAppearance']['theme'] {
  if (process.argv.includes('--cota-theme=dark')) return 'dark'
  if (process.argv.includes('--cota-theme=light')) return 'light'
  return 'system'
}

function initialLightTheme(): DesktopAPI['initialAppearance']['lightTheme'] {
  const argument = process.argv.find((value) => value.startsWith('--cota-light-theme='))
  if (!argument) return undefined
  const parsed = lightThemePresetSchema.safeParse(argument.slice('--cota-light-theme='.length))
  return parsed.success ? parsed.data : undefined
}

function initialDarkTheme(): DesktopAPI['initialAppearance']['darkTheme'] {
  const argument = process.argv.find((value) => value.startsWith('--cota-dark-theme='))
  if (!argument) return undefined
  const parsed = darkThemePresetSchema.safeParse(argument.slice('--cota-dark-theme='.length))
  return parsed.success ? parsed.data : undefined
}

function initialInterfaceColors(): DesktopAPI['initialAppearance']['interfaceColors'] {
  const argument = process.argv.find((value) => value.startsWith('--cota-interface-colors='))
  if (!argument) return undefined
  try {
    return JSON.parse(argument.slice('--cota-interface-colors='.length))
  } catch {
    return undefined
  }
}

const api: DesktopAPI = {
  system: {
    homeDirectory: decodeURIComponent(
      process.argv
        .find((value) => value.startsWith('--cota-home-directory='))
        ?.slice('--cota-home-directory='.length) || '',
    ),
  },
  initialAppearance: {
    theme: initialTheme(),
    lightTheme: initialLightTheme(),
    darkTheme: initialDarkTheme(),
    interfaceColors: initialInterfaceColors(),
  },
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),
  setShortcutRecording: (recording) => ipcRenderer.send('shortcuts:recording', recording),
  setTerminalInputFocused: (focused) => ipcRenderer.send('shortcuts:terminal-focus', focused),
  inspectAgentClis: (checkUpdates = false, provider) =>
    ipcRenderer.invoke('agent:cli-inspect', checkUpdates, provider),
  openAgentCliInstallGuide: (provider) => ipcRenderer.invoke('agent:cli-install-guide', provider),
  updateAgentCli: (provider) => ipcRenderer.invoke('agent:cli-update', provider),
  cancelAgentCliUpdate: (provider, id) =>
    ipcRenderer.invoke('agent:cli-update-cancel', provider, id),
  dismissAgentCliInstallLog: (provider, id) =>
    ipcRenderer.invoke('agent:cli-install-dismiss', provider, id),
  listAgentCliInstalls: () => ipcRenderer.invoke('agent:cli-install-list'),
  readAgentCliInstallTerminal: (provider, attachmentId) =>
    ipcRenderer.invoke('agent:cli-install-terminal', provider, attachmentId),
  detachAgentCliInstallTerminal: (provider, attachmentId) =>
    ipcRenderer.invoke('agent:cli-install-detach', provider, attachmentId),
  acknowledgeAgentCliInstallTerminal: (provider, attachmentId, length) =>
    ipcRenderer.invoke('agent:cli-install-ack', provider, attachmentId, length),
  writeAgentCliInstallTerminal: (id, data, encoding) =>
    ipcRenderer.invoke('agent:cli-install-write', id, data, encoding),
  resizeAgentCliInstallTerminal: (id, cols, rows) =>
    ipcRenderer.invoke('agent:cli-install-resize', id, cols, rows),
  onAgentCliInstall: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: AgentCliInstallEvent) =>
      listener(progress)
    ipcRenderer.on('agent:cli-install-progress', wrapped)
    return () => ipcRenderer.removeListener('agent:cli-install-progress', wrapped)
  },
  accounts: {
    list: (product) => ipcRenderer.invoke('accounts:list', product),
    add: (input) => ipcRenderer.invoke('accounts:add', input),
    importCurrent: (product) => ipcRenderer.invoke('accounts:import-current', product),
    switch: (input) => ipcRenderer.invoke('accounts:switch', input),
    deactivate: (id) => ipcRenderer.invoke('accounts:deactivate', id),
    rename: (input) => ipcRenderer.invoke('accounts:rename', input),
    remove: (id) => ipcRenderer.invoke('accounts:remove', id),
    refresh: (id) => ipcRenderer.invoke('accounts:refresh', id),
    usageRefreshStatuses: () => ipcRenderer.invoke('accounts:usage-refresh-statuses'),
    onUsageRefresh: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, status: AccountUsageRefreshStatus) =>
        listener(status)
      ipcRenderer.on('accounts:usage-refresh', wrapped)
      return () => ipcRenderer.removeListener('accounts:usage-refresh', wrapped)
    },
    reorder: (product, ids) => ipcRenderer.invoke('accounts:reorder', product, ids),
    startOAuth: (product, alias) => ipcRenderer.invoke('accounts:oauth-start', product, alias),
    cancelOAuth: () => ipcRenderer.invoke('accounts:oauth-cancel'),
    onOAuth: (listener) => {
      const wrapped = (_event: Electron.IpcRendererEvent, progress: AccountOAuthProgress) =>
        listener(progress)
      ipcRenderer.on('accounts:oauth-progress', wrapped)
      return () => ipcRenderer.removeListener('accounts:oauth-progress', wrapped)
    },
  },
  usageAnalytics: {
    clearCache: () => ipcRenderer.invoke('analytics:cache-clear'),
    query: (product, range) => ipcRenderer.invoke('analytics:query', product, range),
    queryDashboard: () => ipcRenderer.invoke('analytics:dashboard'),
    listPrices: () => ipcRenderer.invoke('analytics:prices-list'),
    savePrice: (price, replace) => ipcRenderer.invoke('analytics:prices-save', price, replace),
    deletePrice: (key) => ipcRenderer.invoke('analytics:prices-delete', key),
    fetchPrices: () => ipcRenderer.invoke('analytics:prices-fetch'),
    importPrices: (prices) => ipcRenderer.invoke('analytics:prices-import', prices),
  },
  codeHosting: {
    context: (target) => ipcRenderer.invoke('code-hosting:context', target),
    readAccounts: () => ipcRenderer.invoke('code-hosting:accounts-read'),
    accounts: (provider, refresh) => ipcRenderer.invoke('code-hosting:accounts', provider, refresh),
    inspect: (target) => ipcRenderer.invoke('code-hosting:inspect', target),
    creationContext: (target) => ipcRenderer.invoke('code-hosting:creation-context', target),
    refreshBranches: (target, input) =>
      ipcRenderer.invoke('code-hosting:refresh-branches', target, input),
    history: (target, key, page) => ipcRenderer.invoke('code-hosting:history', target, key, page),
    prepare: (target, input) => ipcRenderer.invoke('code-hosting:prepare', target, input),
    create: (target, input) => ipcRenderer.invoke('code-hosting:create', target, input),
    merge: (target, input) => ipcRenderer.invoke('code-hosting:merge', target, input),
    open: (target, number, sourceBranch) =>
      ipcRenderer.invoke('code-hosting:open', target, number, sourceBranch),
    clearCreation: (target, key, sourceBranch) =>
      ipcRenderer.invoke('code-hosting:clear-creation', target, key, sourceBranch),
  },
  platform: process.platform,
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  saveLayout: (layout) => ipcRenderer.invoke('workspace:save-layout', layout),
  openProject: () => ipcRenderer.invoke('project:open'),
  changeProjectGrouping: (change) => ipcRenderer.invoke('project:grouping', change),
  selectProject: (path) => ipcRenderer.invoke('project:select', path),
  inspectRepository: (path) => ipcRenderer.invoke('git:inspect-repository', path),
  listWorktrees: (path) => ipcRenderer.invoke('git:list-worktrees', path),
  listFiles: (target, path) => ipcRenderer.invoke('files:list', target, path),
  readFile: (target, path) => ipcRenderer.invoke('files:read', target, path),
  fileAction: (target, path, action) => ipcRenderer.invoke('files:action', target, path, action),
  watchFiles: (target, paths, listener) => {
    const id = crypto.randomUUID()
    let disposed = false
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      update: { id: string; event: FileWatchEvent },
    ) => {
      if (!disposed && update.id === id) listener(update.event)
    }
    ipcRenderer.on('files:changed', wrapped)
    void ipcRenderer
      .invoke('files:watch', target, paths, id)
      .then((result: Result<boolean>) => {
        if (disposed) return
        if (result.ok && result.value) listener({ kind: 'ready' })
        else
          listener({
            kind: 'unavailable',
            error: result.ok ? '文件监听不可用，请手动刷新。' : result.error,
          })
      })
      .catch(() => {
        if (!disposed) listener({ kind: 'unavailable', error: '文件监听不可用，请手动刷新。' })
      })
    return () => {
      disposed = true
      ipcRenderer.removeListener('files:changed', wrapped)
      void ipcRenderer.invoke('files:unwatch', id).catch(() => {})
    }
  },
  gitStatus: (target) => ipcRenderer.invoke('git:status', target),
  watchGit: (target, listener) => {
    const id = crypto.randomUUID()
    let disposed = false
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      update: { id: string; event: GitWatchEvent },
    ) => {
      if (!disposed && update.id === id) listener(update.event)
    }
    ipcRenderer.on('git:changed', wrapped)
    void ipcRenderer
      .invoke('git:watch', target, id)
      .then((result: Result<boolean>) => {
        if (!disposed) listener(result.ok && result.value ? 'ready' : 'unavailable')
      })
      .catch(() => {
        if (!disposed) listener('unavailable')
      })
    return () => {
      disposed = true
      ipcRenderer.removeListener('git:changed', wrapped)
      void ipcRenderer.invoke('git:unwatch', id).catch(() => {})
    }
  },
  gitDiff: (target, file) => ipcRenderer.invoke('git:diff', target, file),
  gitMutate: (input) => ipcRenderer.invoke('git:mutate', input),
  generateCommitMessage: (input) => ipcRenderer.invoke('git:generate-commit-message', input),
  cancelCommitMessage: (input) => ipcRenderer.invoke('git:cancel-commit-message', input),
  gitBranches: (target, id, force = false) =>
    ipcRenderer.invoke('git:branch-snapshot', target, id, force),
  releaseGitBranches: (id) => ipcRenderer.invoke('git:release-branches', id),
  onGitBranchesChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, repositoryId: string) =>
      listener(repositoryId)
    ipcRenderer.on('git:branches-changed', wrapped)
    return () => ipcRenderer.removeListener('git:branches-changed', wrapped)
  },
  gitHistory: (target, request) => ipcRenderer.invoke('git:history', target, request),
  gitCompare: (target, request) => ipcRenderer.invoke('git:compare', target, request),
  createGitWorktree: (input) => ipcRenderer.invoke('git:create-worktree', input),
  planGitWorktree: (input) => ipcRenderer.invoke('git:plan-worktree', input),
  suggestWorktreeName: (path) => ipcRenderer.invoke('git:suggest-worktree-name', path),
  scanWorktrees: (path) => ipcRenderer.invoke('git:scan-worktrees', path),
  linkGitWorktree: (path, target) => ipcRenderer.invoke('git:link-worktree', path, target),
  inspectWorktreeRemoval: (id) => ipcRenderer.invoke('git:inspect-removal', id),
  removeGitWorktree: (id, deleteBranch) =>
    ipcRenderer.invoke('git:remove-worktree', id, deleteBranch),
  unlinkGitWorktree: (id) => ipcRenderer.invoke('git:unlink-worktree', id),
  worktreeSetupConfig: (path) => ipcRenderer.invoke('worktree-setup:config', path),
  saveWorktreeSetupConfig: (path, value) =>
    ipcRenderer.invoke('worktree-setup:save-config', path, value),
  inspectWorktreeSetup: (target) => ipcRenderer.invoke('worktree-setup:inspect', target),
  startWorktreeSetup: (target, definition) =>
    ipcRenderer.invoke('worktree-setup:start', target, definition),
  stopWorktreeSetup: (target) => ipcRenderer.invoke('worktree-setup:stop', target),
  workspacePath: (target) => ipcRenderer.invoke('workspace:path', target),
  listWorkspaceOpeners: () => ipcRenderer.invoke('workspace:openers'),
  getWorkspaceOpenerIcons: (ids) => ipcRenderer.invoke('workspace:opener-icons', ids),
  openWorkspaceWith: (path, openerId) => ipcRenderer.invoke('workspace:open-with', path, openerId),
  removeWorkspace: (target) => ipcRenderer.invoke('workspace:remove', target),
  removeProject: (path) => ipcRenderer.invoke('project:remove', path),
  getDefaultShell: () => ipcRenderer.invoke('shell:default'),
  savePreferences: (preferences) => ipcRenderer.invoke('preferences:save', preferences),
  sendTestNotification: () => ipcRenderer.invoke('notifications:test'),
  openNotificationSettings: () => ipcRenderer.invoke('notifications:open-settings'),
  chooseNotificationSound: () => ipcRenderer.invoke('notifications:choose-sound'),
  onNotificationSound: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, source: string) => listener(source)
    ipcRenderer.on('notifications:sound', wrapped)
    return () => ipcRenderer.removeListener('notifications:sound', wrapped)
  },
  onWarning: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, message: string) => listener(message)
    ipcRenderer.on('app:warning', wrapped)
    return () => ipcRenderer.removeListener('app:warning', wrapped)
  },
  readAgentClis: () => ipcRenderer.invoke('agent:cli-read'),
  onAgentClis: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, cache: AgentCliCache) => listener(cache)
    ipcRenderer.on('agent:clis-changed', wrapped)
    return () => ipcRenderer.removeListener('agent:clis-changed', wrapped)
  },
  detectAgentHooks: (provider) => ipcRenderer.invoke('agent:hooks-detect', provider),
  installAgentHook: (provider) => ipcRenderer.invoke('agent:hooks-install', provider),
  trustAgentHook: (provider) => ipcRenderer.invoke('agent:hooks-trust', provider),
  uninstallAgentHook: (provider) => ipcRenderer.invoke('agent:hooks-uninstall', provider),
  readAgent: (id, launchId, revision) => ipcRenderer.invoke('agent:read', id, launchId, revision),
  setVisibleTerminal: (id) => ipcRenderer.invoke('agent:visible', id),
  onAgentFocus: (listener) => {
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      target: Pick<AgentSession, 'terminalId' | 'launchId'>,
    ) => listener(target)
    ipcRenderer.on('agent:focus', wrapped)
    return () => ipcRenderer.removeListener('agent:focus', wrapped)
  },
  onAgent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, event: AgentUpdate) => listener(event)
    ipcRenderer.on('agent:event', wrapped)
    return () => ipcRenderer.removeListener('agent:event', wrapped)
  },
  createTerminal: (options) => ipcRenderer.invoke('terminal:create', options),
  attachTerminal: (options) => ipcRenderer.invoke('terminal:attach', options),
  terminalHostState: () => ipcRenderer.invoke('terminal:host-state'),
  retryTerminalHost: () => ipcRenderer.invoke('terminal:host-retry'),
  onTerminalHost: (listener) => {
    const channel = 'terminal:host-event'
    const wrapped = (_event: Electron.IpcRendererEvent, event: TerminalHostEvent) => listener(event)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  },
  detachTerminal: (id, attachmentId) => ipcRenderer.invoke('terminal:detach', id, attachmentId),
  writeTerminal: (id, data, encoding = 'utf8') =>
    ipcRenderer.invoke('terminal:write', id, data, encoding),
  resizeTerminal: (id, cols, rows) => ipcRenderer.invoke('terminal:resize', id, cols, rows),
  acknowledge: (id, attachmentId, length) =>
    ipcRenderer.send('terminal:ack', id, attachmentId, length),
  closeTerminal: (id) => ipcRenderer.invoke('terminal:close', id),
  stopService: (id) => ipcRenderer.invoke('service:stop', id),
  openService: (id) => ipcRenderer.invoke('service:open', id),
  scanWorkspacePorts: (target) => ipcRenderer.invoke('ports:scan', target),
  stopWorkspacePort: (target, id) => ipcRenderer.invoke('ports:stop', target, id),
  openWorkspacePort: (target, id) => ipcRenderer.invoke('ports:open', target, id),
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.send('window:toggle-maximize'),
  isWindowMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onWindowMaximized: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, maximized: boolean) => listener(maximized)
    ipcRenderer.on('window:maximized-changed', wrapped)
    return () => ipcRenderer.removeListener('window:maximized-changed', wrapped)
  },
  closeWindow: () => ipcRenderer.send('app:close-window'),
  forceExitApp: () => ipcRenderer.invoke('app:force-exit'),
  respondToConfirmation: (id, confirmed) =>
    ipcRenderer.invoke('app:confirm-response', id, confirmed),
  onConfirmation: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, request: ConfirmationRequest) =>
      listener(request)
    ipcRenderer.on('app:confirm', wrapped)
    return () => ipcRenderer.removeListener('app:confirm', wrapped)
  },
  onExitProgress: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: AppExitProgress | null) =>
      listener(progress)
    ipcRenderer.on('app:exit-progress', wrapped)
    return () => ipcRenderer.removeListener('app:exit-progress', wrapped)
  },
  onExitLayoutRequest: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, id: string) => {
      void ipcRenderer.invoke('app:exit-layout', id, listener()).catch(console.error)
    }
    ipcRenderer.on('app:exit-layout-request', wrapped)
    return () => ipcRenderer.removeListener('app:exit-layout-request', wrapped)
  },
  onTerminal: (id, listener) => {
    const channel = `terminal:event:${id}`
    const wrapped = (_event: Electron.IpcRendererEvent, event: TerminalEvent) => listener(event)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  },
  onShortcut: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, shortcut: Shortcut) => listener(shortcut)
    ipcRenderer.on('app:shortcut', wrapped)
    return () => {
      ipcRenderer.removeListener('app:shortcut', wrapped)
    }
  },
}
contextBridge.exposeInMainWorld('desktop', api)
