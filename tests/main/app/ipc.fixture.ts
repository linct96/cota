import { beforeAll, beforeEach, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { NotificationSound } from '../../../src/shared/notification-sounds'
import { hookFiles } from '../../../src/main/agents/hooks/managed'
import { DEFAULT_CONFIG } from '../../../src/shared/contracts'
import type {
  AgentProvider,
  AgentUpdate,
  Preferences,
  WorkspaceLayout,
  WorktreeRecord,
} from '../../../src/shared/contracts'
import type * as FsModule from 'node:fs'
import type * as ChildProcessModule from 'node:child_process'
import { AGENT_CLI_PROVIDERS, agentCliEntry } from '../../../src/shared/agent-cli'
import type { AgentCliCache } from '../../../src/shared/agent-cli'
import type * as ManagedModule from '../../../src/main/agents/hooks/managed'
import type * as ShellModule from '../../../src/main/system/shell'

const mocks = vi.hoisted(() => {
  const frame = { url: 'http://localhost:5173/' }
  const agentCliCache: AgentCliCache = {
    entries: {
      pi: { checkedAt: 1, pathEnv: '/tmp', executable: '/tmp/pi-fixture', version: '1.3.0' },
      codex: {
        checkedAt: 1,
        pathEnv: '/tmp',
        executable: '/tmp/codex-fixture',
        version: '0.159.0',
      },
      claude: {
        checkedAt: 1,
        pathEnv: '/tmp',
        executable: '/tmp/claude-fixture',
        version: '2.1.196',
      },
      agy: { checkedAt: 1, pathEnv: '/tmp' },
    },
  }
  const config: {
    preferences: Pick<
      Preferences,
      | 'notificationsEnabled'
      | 'confirmCloseRunningTerminal'
      | 'notificationSound'
      | 'turnCompleteNotification'
      | 'shellPath'
      | 'scrollback'
      | 'quickCommands'
      | 'openWith'
    >
    projects: string[]
    worktreeRecords: WorktreeRecord[]
    layout?: WorkspaceLayout
  } = {
    preferences: {
      notificationsEnabled: true,
      confirmCloseRunningTerminal: true,
      notificationSound: 'system',
      turnCompleteNotification: 'unfocused',
      shellPath: null,
      scrollback: 5000,
      quickCommands: [],
      openWith: [{ id: 'zed', name: 'Zed', command: 'zed', arguments: '{path}' }],
    },
    projects: [],
    worktreeRecords: [],
  }
  return {
    handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
    appEvents: new Map<string, (event: { preventDefault: () => void }) => void>(),
    ipcEvents: new Map<string, (event: unknown) => void>(),
    exit: vi.fn(),
    loadRenderer: vi.fn(),
    rendererEvents: new Map<
      string,
      (details?: { isMainFrame: boolean; isSameDocument: boolean }) => void
    >(),
    contents: {
      mainFrame: frame,
      setWindowOpenHandler: vi.fn(),
      on: (
        name: string,
        listener: (details?: { isMainFrame: boolean; isSameDocument: boolean }) => void,
      ) => mocks.rendererEvents.set(name, listener),
      send: vi.fn(),
      isDestroyed: () => false,
      session: {
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
      },
    },
    confirm: vi.fn(),
    chooseFile: vi.fn(),
    readSound: vi.fn(),
    detectAgents: vi.fn(),
    inspectHook: vi.fn(),
    installHook: vi.fn(),
    trustHook: vi.fn(),
    uninstallHook: vi.fn(),
    list: vi.fn().mockResolvedValue([]),
    sendAgent: undefined as ((event: AgentUpdate) => void) | undefined,
    windowFocused: false,
    notify: vi.fn(),
    notificationClick: undefined as (() => void) | undefined,
    notificationSupported: true,
    notificationFails: false,
    notificationFailedEvent: false,
    notificationError: '',
    spawn: vi.fn(),
    startBlocker: vi.fn().mockReturnValue(17),
    stopBlocker: vi.fn(),
    isBlockerStarted: vi.fn().mockReturnValue(true),
    config,
    agentCliCache,
    resolveShell: vi.fn().mockResolvedValue('/bin/bash'),
    openWorkspaceWith: vi.fn(),
    listWorkspaceOpeners: vi.fn(),
    getWorkspaceOpenerIcons: vi.fn(),
    openPath: vi.fn(),
    openExternal: vi.fn(),
    trashItem: vi.fn(),
    addProject: vi.fn(),
    assertBaseWorkspaceRemovable: vi.fn(),
    setScrollback: vi.fn(),
    readAgent: vi.fn(),
    hasLive: vi.fn(),
    needsCloseConfirmation: vi.fn(),
    close: vi.fn(),
    closeCliInstalls: vi.fn(),
    flush: vi.fn(),
    hostGeneration: 1,
    saveLayout: vi.fn(),
    canSaveLayout: true,
    shutdown: vi.fn(),
    forceStopHost: vi.fn(),
    connectFailure: undefined as Error | undefined,
    disconnect: vi.fn(),
    detachAll: vi.fn(),
    buildMenu: vi.fn(
      (template: { submenu?: { label?: string; click?: () => void }[] }[]) => template,
    ),
    quit: vi.fn(),
    closeWorkspace: vi.fn(),
    closeProject: vi.fn(),
    removeProject: vi.fn(),
    create: vi.fn(),
    inspectRepository: vi.fn(),
    listWorktrees: vi.fn(),
    createWorktree: vi.fn(),
    startWorktreeSetup: vi.fn(),
    scanWorktrees: vi.fn(),
    saveWorkspaceClosure: vi.fn(),
    withTerminalTarget: vi.fn(),
    gitStatus: vi.fn(),
    gitDiff: vi.fn(),
    gitMutate: vi.fn(),
    gitReferences: vi.fn(),
    gitHistory: vi.fn(),
    gitCompare: vi.fn(),
    hostingCapture: vi.fn(),
    hostingResolve: vi.fn(),
    hostingInspect: vi.fn(),
    hostingReadAccounts: vi.fn(),
    hostingAccounts: vi.fn(),
  }
})
vi.mock('../../../src/main/settings/notification-sound', () => ({
  readNotificationSound: mocks.readSound,
}))
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof FsModule>()),
  mkdirSync: vi.fn(),
}))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcessModule>()),
  spawn: mocks.spawn,
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    requestSingleInstanceLock: () => true,
    on: (name: string, listener: (event: { preventDefault: () => void }) => void) =>
      mocks.appEvents.set(name, listener),
    quit: mocks.quit,
    whenReady: () => Promise.resolve(),
    setName: vi.fn(),
    setPath: vi.fn(),
    getPath: () => '/tmp/cota-removal-test',
    exit: mocks.exit,
  },
  BrowserWindow: class {
    webContents = mocks.contents
    on = vi.fn()
    once = vi.fn()
    loadURL = mocks.loadRenderer
    isDestroyed = () => false
    isMinimized = () => false
    getNormalBounds = () => ({ width: 1240, height: 800 })
    isMaximized = () => true
    show = vi.fn()
    focus = vi.fn()
    isFocused = () => mocks.windowFocused
  },
  Notification: class extends EventEmitter {
    static isSupported = () => mocks.notificationSupported
    constructor(options: unknown) {
      super()
      mocks.notify(options)
    }
    override on(name: string, callback: () => void) {
      if (name === 'click') mocks.notificationClick = callback
      return super.on(name, callback)
    }
    show() {
      if (mocks.notificationFails) throw new Error('unavailable')
      this.emit(mocks.notificationFailedEvent ? 'failed' : 'show', {}, mocks.notificationError)
    }
    close = vi.fn()
  },
  dialog: {
    showMessageBox: mocks.confirm,
    showOpenDialog: mocks.chooseFile,
    showErrorBox: vi.fn(),
  },
  ipcMain: {
    handle: (channel: string, action: (event: unknown, ...args: unknown[]) => Promise<unknown>) => {
      mocks.handlers.set(channel, action)
    },
    on: (channel: string, listener: (event: unknown) => void) =>
      mocks.ipcEvents.set(channel, listener),
  },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } }) },
  nativeTheme: { on: vi.fn() },
  systemPreferences: { registerDefaults: vi.fn() },
  powerMonitor: { on: vi.fn() },
  powerSaveBlocker: {
    start: mocks.startBlocker,
    stop: mocks.stopBlocker,
    isStarted: mocks.isBlockerStarted,
  },
  shell: { openPath: mocks.openPath, openExternal: mocks.openExternal, trashItem: mocks.trashItem },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: mocks.buildMenu },
}))
vi.mock('../../../src/main/git/worktrees/manager', () => ({
  WorktreeManager: class {
    inspectRepository = mocks.inspectRepository
    listWorktrees = mocks.listWorktrees
    createWorktree = mocks.createWorktree
    scanWorktrees = mocks.scanWorktrees
    withTerminalTarget = mocks.withTerminalTarget
    initializing = new Set<string>()
    removing = false
  },
}))
vi.mock('../../../src/main/git/worktrees/setup', () => ({
  WorktreeSetupService: class {
    start = mocks.startWorktreeSetup
    running = false
    close = vi.fn().mockResolvedValue(undefined)
  },
}))
vi.mock('../../../src/main/code-hosting/service', () => ({
  CodeHostingService: class {
    capture = mocks.hostingCapture
    resolveContext = mocks.hostingResolve
    inspect = mocks.hostingInspect
    readAccounts = mocks.hostingReadAccounts
    accounts = mocks.hostingAccounts
    prune = vi.fn()
    close = vi.fn()
    invalidateRemoteBranches = vi.fn()
  },
}))
vi.mock('../../../src/main/git/branches/service', () => ({
  isBranchMutation: (input: { action: string }) =>
    [
      'fetch',
      'pull',
      'push',
      'publish',
      'sync',
      'create-branch',
      'create-and-switch-branch',
      'switch-branch',
      'delete-branch',
    ].includes(input.action),
  BranchService: class {
    subscribe = vi.fn()
    release = vi.fn()
    prune = vi.fn()
    invalidate = vi.fn()
    invalidateRepository = vi.fn()
    invalidateProjects = vi.fn()
    mutate = mocks.gitMutate
    close = vi.fn()
    async query(path: string) {
      const references = await mocks.gitReferences(path)
      return {
        snapshot: { branches: references?.branches || [], remoteHeads: [] },
        remotes: references?.remotes || [],
      }
    }
  },
}))
vi.mock('../../../src/main/git/source-control/service', () => ({
  SourceControlService: class {
    status = mocks.gitStatus
    diff = mocks.gitDiff
    mutate = mocks.gitMutate
    references = mocks.gitReferences
    history = mocks.gitHistory
    compare = mocks.gitCompare
  },
}))
vi.mock('../../../src/main/system/open-with', () => ({
  openWorkspaceWith: mocks.openWorkspaceWith,
  listWorkspaceOpeners: mocks.listWorkspaceOpeners,
}))
vi.mock('../../../src/main/system/open-with-icons', () => ({
  getWorkspaceOpenerIcons: mocks.getWorkspaceOpenerIcons,
}))
vi.mock('../../../src/main/agents/cli/registry', () => ({
  detectAgents: mocks.detectAgents,
  resolveAgent: (provider: AgentProvider, _settings: unknown, cache: AgentCliCache) => {
    try {
      return Promise.resolve({
        executable: cache.entries[provider].executable,
        cliExecutable: cache.entries[provider].executable,
        args: [],
        env: {},
      })
    } catch (cause) {
      return Promise.reject(cause)
    }
  },
}))
vi.mock('../../../src/main/agents/hooks/managed', async (importOriginal) => ({
  ...(await importOriginal<typeof ManagedModule>()),
  inspectAgentHook: mocks.inspectHook,
  installAgentHook: mocks.installHook,
  trustAgentHook: mocks.trustHook,
  uninstallAgentHook: mocks.uninstallHook,
}))
vi.mock('../../../src/main/system/shell', async (original) => ({
  ...(await original<typeof ShellModule>()),
  resolveShell: mocks.resolveShell,
  loginShellEnvironment: vi.fn().mockResolvedValue({ HOME: '/tmp/cota-hook-fixture' }),
  shellEnvironment: () => ({ HOME: '/tmp/cota-hook-fixture' }),
}))
vi.mock('../../../src/main/agents/cli/install-terminal', () => ({
  AgentCliInstallTerminals: class {
    close = mocks.closeCliInstalls
    detachAll = vi.fn()
  },
}))
vi.mock('../../../src/main/accounts/service', () => ({
  AccountService: class {
    close = vi.fn().mockResolvedValue(undefined)
  },
}))
vi.mock('../../../src/main/accounts/usage-refresh', () => ({
  AccountUsageScheduler: class {
    start = vi.fn().mockResolvedValue(undefined)
    close = vi.fn().mockResolvedValue(undefined)
    configure = vi.fn()
    wake = vi.fn()
    clearError = vi.fn()
    snapshot = vi.fn().mockReturnValue([])
  },
}))
vi.mock('../../../src/main/agents/cli/cache', () => ({
  AgentCliCacheStore: class {
    load = vi.fn().mockResolvedValue(undefined)
    snapshot = () => structuredClone(mocks.agentCliCache)
    save = (cache: AgentCliCache) =>
      Promise.resolve().then(() => {
        mocks.agentCliCache = structuredClone(cache)
      })
  },
}))
vi.mock('../../../src/main/settings/config-store', () => ({
  ConfigStore: class {
    load = () => Promise.resolve({})
    removeProject = mocks.removeProject
    assertBaseWorkspaceRemovable = mocks.assertBaseWorkspaceRemovable
    closeWorkspace = mocks.saveWorkspaceClosure
    saveLayout = mocks.saveLayout
    get canSaveLayout() {
      return mocks.canSaveLayout
    }
    flush = mocks.flush
    snapshot = () => structuredClone(mocks.config)
    addProject = mocks.addProject
  },
}))
vi.mock('../../../src/main/host/host-client', () => ({
  forceStopTerminalHost: mocks.forceStopHost,
  connectTerminalHost: (_path: string, _send: unknown, sendAgent: (event: AgentUpdate) => void) => {
    try {
      if (mocks.connectFailure) throw mocks.connectFailure
      mocks.sendAgent = sendAgent
      const request = (method: string, args: unknown[]) => {
        if (method === 'closeWorkspace') return mocks.closeWorkspace(...args)
        if (method === 'closeProject') return mocks.closeProject(...args)
        if (method === 'create') return mocks.create(...args)
        if (method === 'list') return mocks.list(...args)
        if (method === 'setScrollback') return mocks.setScrollback(...args)
        if (method === 'readAgent') return mocks.readAgent(...args)
        if (method === 'hasLive') return mocks.hasLive()
        if (method === 'needsCloseConfirmation') return mocks.needsCloseConfirmation(...args)
        if (method === 'close') return mocks.close(...args)
        if (method === 'shutdown') return mocks.shutdown()
        throw new Error(`Unexpected method: ${method}`)
      }
      return Promise.resolve({
        disconnect: mocks.disconnect,
        detachAll: mocks.detachAll,
        get connectionGeneration() {
          return mocks.hostGeneration
        },
        assertConnection: (generation: number) => {
          if (generation !== mocks.hostGeneration)
            throw new Error('Terminal Host 连接已变化；操作未发送，请重试。')
        },
        connectionState: 'connected',
        bootstrapRequest: request,
        request,
      })
    } catch (cause) {
      return Promise.reject(cause)
    }
  },
}))

const initialPreferences = structuredClone(mocks.config.preferences)
const initialAgentCliCache = structuredClone(mocks.agentCliCache)
const event = { sender: mocks.contents, senderFrame: mocks.contents.mainFrame }
const path = '/missing/中文 项目'
const target = {
  projectPath: path,
  workspaceId: '11111111-1111-4111-8111-111111111111',
}
const extra = {
  projectPath: path,
  workspaceId: '22222222-2222-4222-8222-222222222222',
}
const remove = (value: unknown = target) => mocks.handlers.get('workspace:remove')!(event, value)
const stopAllAndQuit = () => {
  const template = mocks.buildMenu.mock.calls.at(-1)![0]
  template
    .flatMap((menu) => menu.submenu || [])
    .find((item) => item.label === '结束全部任务并退出')!.click!()
}

async function blockHookInspectionUntilInstallStops() {
  let finishInspection!: () => void
  mocks.detectAgents.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishInspection = () =>
          resolve(AGENT_CLI_PROVIDERS.map((id) => agentCliEntry(initialAgentCliCache, id)))
      }),
  )
  // Model Codex inspection waiting for the CLI installation to leave its shared queue.
  void mocks.handlers.get('agent:hooks-install')!(event, 'codex')
  await vi.waitFor(() => expect(mocks.detectAgents).toHaveBeenCalledOnce())
  mocks.closeCliInstalls.mockImplementationOnce(() => {
    try {
      return Promise.resolve(finishInspection())
    } catch (cause) {
      return Promise.reject(cause)
    }
  })
}

beforeAll(async () => {
  mocks.config.preferences = { ...DEFAULT_CONFIG.preferences, ...mocks.config.preferences }
  vi.stubEnv('ELECTRON_RENDERER_URL', mocks.contents.mainFrame.url)
  try {
    await import('../../../src/main/index')
    await vi.waitFor(() => expect(mocks.handlers.has('workspace:remove')).toBe(true))
  } finally {
    vi.unstubAllEnvs()
  }
})
beforeEach(() => {
  mocks.contents.mainFrame.url = 'http://localhost:5173/'
  vi.clearAllMocks()
  mocks.config.preferences = {
    ...DEFAULT_CONFIG.preferences,
    ...structuredClone(initialPreferences),
  }
  mocks.windowFocused = false
  mocks.notificationSupported = true
  mocks.notificationFails = false
  mocks.notificationFailedEvent = false
  mocks.notificationError = ''
  mocks.contents.send.mockImplementation((channel: string, value: unknown) => {
    if (channel === 'app:exit-layout-request')
      void mocks.handlers.get('app:exit-layout')!(event, value, undefined)
  })
  mocks.canSaveLayout = true
  mocks.saveLayout.mockReset().mockResolvedValue(undefined)
  mocks.readSound.mockImplementation((sound: NotificationSound) =>
    Promise.resolve(typeof sound === 'string' ? undefined : 'data:audio/mpeg;base64,SUQz'),
  )
  mocks.closeWorkspace.mockResolvedValue(undefined)
  mocks.closeProject.mockResolvedValue(undefined)
  mocks.removeProject.mockResolvedValue(undefined)
  mocks.assertBaseWorkspaceRemovable.mockReset()
  mocks.list.mockResolvedValue([])
  mocks.scanWorktrees.mockImplementation(() =>
    Promise.resolve({
      entries: [],
      external: [],
      repository: { status: 'nonGit', projectPath: path, error: 'not Git' },
    }),
  )
  mocks.saveWorkspaceClosure.mockResolvedValue(undefined)
  mocks.withTerminalTarget.mockImplementation((workspaceTarget, action) => {
    try {
      return Promise.resolve(
        action({
          projectPath: workspaceTarget.projectPath,
          workspaceId: workspaceTarget.workspaceId,
          cwd: workspaceTarget.projectPath,
          workspaceKind: 'local',
        }),
      )
    } catch (cause) {
      return Promise.reject(cause)
    }
  })
  mocks.agentCliCache = structuredClone(initialAgentCliCache)
  mocks.config.projects = []
  mocks.config.worktreeRecords = []
  delete mocks.config.layout
  mocks.config.preferences.confirmCloseRunningTerminal = true
  mocks.setScrollback.mockResolvedValue(undefined)
  mocks.hasLive.mockResolvedValue(true)
  mocks.needsCloseConfirmation.mockResolvedValue(true)
  mocks.close.mockResolvedValue(undefined)
  mocks.closeCliInstalls.mockReset().mockResolvedValue(undefined)
  mocks.flush.mockResolvedValue(undefined)
  mocks.hostGeneration = 1
  mocks.shutdown.mockResolvedValue(undefined)
  mocks.detachAll.mockReset().mockResolvedValue(undefined)
  mocks.forceStopHost.mockReset().mockResolvedValue(undefined)
  mocks.connectFailure = undefined
  mocks.openWorkspaceWith.mockResolvedValue(undefined)
  mocks.getWorkspaceOpenerIcons.mockReset().mockResolvedValue({})
  mocks.openPath.mockResolvedValue('')
  mocks.openExternal.mockReset().mockResolvedValue(undefined)
  mocks.detectAgents.mockResolvedValue([
    { provider: 'codex', version: '0.159.0', executable: '/tmp/codex-fixture' },
  ])
  mocks.inspectHook.mockImplementation((provider, env) => {
    try {
      const { config, loader } = hookFiles(provider, env)
      return Promise.resolve({
        provider,
        state: 'missing',
        paths: provider === 'codex' ? [loader, config] : [config],
        detail: 'missing',
      })
    } catch (cause) {
      return Promise.reject(cause)
    }
  })
  mocks.uninstallHook.mockImplementation((provider) =>
    Promise.resolve({
      provider,
      state: 'missing',
      paths: ['/tmp/cota-hook-fixture/hooks.json'],
      detail: 'missing',
    }),
  )
  mocks.trustHook.mockImplementation((provider) =>
    Promise.resolve({
      provider,
      state: 'installed',
      paths: ['/tmp/cota-hook-fixture/hooks.json'],
      detail: 'trusted',
    }),
  )
  mocks.installHook.mockImplementation((provider) =>
    Promise.resolve({
      provider,
      state: 'installed',
      paths: ['/tmp/cota-hook-fixture/hooks.json'],
      detail: 'installed',
    }),
  )
})

export {
  mocks,
  event,
  path,
  target,
  extra,
  remove,
  stopAllAndQuit,
  blockHookInspectionUntilInstallStops,
  initialAgentCliCache,
}
