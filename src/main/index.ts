import { app, dialog, nativeTheme, powerMonitor, systemPreferences } from 'electron'
import type { BrowserWindow } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConfigStore } from './settings/config-store'
import { AccountService } from './accounts/service'
import { AccountUsageScheduler } from './accounts/usage-refresh'
import { registerAccountsIPC } from './accounts/ipc'
import { registerAnalyticsIPC } from './analytics/ipc'
import type { UsageAnalyticsService } from './analytics/service'
import { SourceControlService } from './git/source-control/service'
import { registerGitIPC } from './git/ipc'
import type { GitResources } from './git/ipc'
import { CodeHostingService } from './code-hosting/service'
import { HostingAccountsCache } from './code-hosting/accounts-cache'
import { registerCodeHostingIPC } from './code-hosting/ipc'
import { WorktreeManager } from './git/worktrees/manager'
import { WorktreeSetupService } from './git/worktrees/setup'
import { registerWorkspaceIPC } from './workspace/ipc'
import { registerFilesIPC } from './files/ipc'
import type { FileExplorerWatches } from './files/file-explorer-watch'
import { registerPortsIPC } from './ports/ipc'
import type { WorkspacePorts } from './ports/workspace-ports'
import { CommitMessageService } from './git/commit-message/service'
import { AgentSleepPrevention } from './agents/runtime/sleep-prevention'
import { createDesktopNotifications } from './agents/notifications/desktop'
import { registerAgentsIPC } from './agents/ipc'
import { AgentCliCacheStore } from './agents/cli/cache'
import { AgentCliManagement } from './agents/cli/management'
import { AgentCliInstallTerminals } from './agents/cli/install-terminal'
import { connectTerminalHost } from './host/host-client'
import { packagedHostBuilds } from './host/host-build'
import type { HostClient } from './host/host-client'
import { registerTerminalIPC } from './terminal/ipc'
import { registerSettingsIPC } from './settings/ipc'
import { AppLifecycle } from './app/lifecycle'
import { AppRenderer } from './app/renderer'
import { createAppWindow } from './app/window'
import { installMenu } from './app/menu'
import { createAppTray } from './app/tray'
import { createIPC } from './app/ipc'
import { appConfigDirectory, appPaths } from './app/paths'

let window: BrowserWindow | undefined
let appTray: { dispose: () => void } | undefined
// Recovery IPC is installed without a Host; createIPC blocks Host-dependent calls on startup failure.
let manager: HostClient | undefined
let config: ConfigStore
let agentClis: AgentCliManagement
let accounts: AccountService
let usageScheduler: AccountUsageScheduler | undefined
let usageAnalytics: UsageAnalyticsService | undefined
let worktrees: WorktreeManager
let worktreeSetups: WorktreeSetupService
let codeHosting: CodeHostingService | undefined
let git: GitResources | undefined
let fileWatches: FileExplorerWatches | undefined
let workspacePorts: WorkspacePorts | undefined
const sourceControl = new SourceControlService()
const commitMessages = new CommitMessageService((settings, execute) =>
  agentClis.run('pi', settings, execute),
)
const agentSleep = new AgentSleepPrevention()
const getWindow = () => window
const renderer = new AppRenderer(getWindow)
const cliInstallTerminals = new AgentCliInstallTerminals((event) =>
  renderer.send('agent:cli-install-progress', event),
)
const lifecycle = new AppLifecycle({
  getWindow,
  getManager: () => manager,
  getConfig: () => config,
  getWorktrees: () => worktrees,
  getWorktreeSetups: () => worktreeSetups,
  getAccounts: () => accounts,
  getUsageScheduler: () => usageScheduler,
  closeResources: () => {
    if (git) git.close()
    else codeHosting?.close()
    fileWatches?.close()
  },
  renderer,
  agentSleep,
  commitMessages,
  cliInstallTerminals,
})
const appName = app.isPackaged ? 'Cota' : 'Cota Dev'
const rendererFile = join(__dirname, '../renderer/index.html')
const devURL = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
const rendererURL = URL.parse(devURL || pathToFileURL(rendererFile).href)?.href.split('#')[0]
const { handle, trusted } = createIPC(getWindow, rendererURL, lifecycle)

const configDirectory = appConfigDirectory(app.isPackaged)
mkdirSync(configDirectory, { recursive: true, mode: 0o700 })
if (!app.isPackaged) {
  const userData = join(app.getPath('appData'), appName)
  mkdirSync(userData, { recursive: true, mode: 0o700 })
  app.setName(appName)
  app.setPath('userData', userData)
  app.setPath('sessionData', userData)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  if (process.platform === 'darwin') {
    systemPreferences.registerDefaults({
      NSDisabledDictationMenuItem: true,
      NSDisabledCharacterPaletteMenuItem: true,
      // shortcut: undocumented AppKit default; revisit if a macOS update restores AutoFill.
      NSAutoFillSystemInsertMenuEnabled: false,
    })
  }

  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.show()
    window?.focus()
  })
  app.on('before-quit', (event) => {
    if (!lifecycle.exiting && (manager || lifecycle.startupError || lifecycle.exitPending)) {
      event.preventDefault()
      void lifecycle.requestExit()
    }
  })
  app.on('will-quit', () => {
    appTray?.dispose()
    agentSleep.dispose()
    workspacePorts?.dispose()
    usageAnalytics?.dispose()
  })
  void (async () => {
    try {
      await app.whenReady()
      app.setName(appName)
      if (!app.isPackaged && process.platform === 'darwin') {
        try {
          app.dock?.setIcon(join(__dirname, '../../resources/icon.png'))
        } catch {
          /* Ignore icon load errors in headless or test environments. */
        }
      }
      const userData = app.getPath('userData')
      const paths = appPaths(configDirectory, userData)
      config = new ConfigStore(paths.config, paths.workspaceState, paths.legacyConfig)
      codeHosting = new CodeHostingService(
        config,
        sourceControl,
        undefined,
        undefined,
        new HostingAccountsCache(paths.hostingAccountsCache),
      )
      accounts = new AccountService(paths.accounts, (progress) =>
        renderer.send('accounts:oauth-progress', progress),
      )
      const warning = (await config.load()).warning
      usageScheduler = new AccountUsageScheduler(
        accounts,
        paths.usageRefreshState,
        config.snapshot().preferences.usageRefresh,
        () => {
          if (lifecycle.exitPending || lifecycle.exiting) return false
          try {
            config.assertWritable()
            return true
          } catch {
            return false
          }
        },
        (status) => renderer.send('accounts:usage-refresh', status),
      )
      await usageScheduler.start()
      agentClis = new AgentCliManagement(new AgentCliCacheStore(paths.agentCliCache), (cache) =>
        renderer.send('agent:clis-changed', cache),
      )
      await agentClis
        .initialize(config.snapshot().preferences)
        .catch((error) => renderer.warn(`Agent CLI 初始化失败：${String(error)}`))
      agentSleep.setEnabled(config.snapshot().preferences.preventSleep)
      powerMonitor.on('suspend', () => manager?.suspend())
      powerMonitor.on('resume', () => {
        agentSleep.refresh()
        usageScheduler?.wake()
        if (!lifecycle.exitPending && !lifecycle.exiting) void manager?.resume()
      })
      nativeTheme.themeSource = config.snapshot().preferences.theme
      worktrees = new WorktreeManager(config, paths.worktrees)
      worktreeSetups = new WorktreeSetupService(
        config,
        worktrees,
        paths.worktreeSetups,
        (message) => renderer.warn(message),
      )
      const desktopNotifications = createDesktopNotifications({
        config,
        renderer,
        getWindow,
        getManager: () => manager,
      })
      try {
        manager = await connectTerminalHost(
          userData,
          (event) => renderer.send(`terminal:event:${event.id}`, event),
          (event) => {
            agentSleep.receive(event)
            desktopNotifications.notifications.receive(event)
            renderer.send('agent:event', event)
          },
          (event) => renderer.send('terminal:host-event', event),
          app.isPackaged
            ? packagedHostBuilds(
                userData,
                app.getAppPath(),
                process.execPath,
                process.versions.electron,
              )
            : undefined,
          configDirectory,
        )
      } catch (error) {
        // Keep the recovery window available without reusing or stopping an incompatible Host.
        lifecycle.startupError = error instanceof Error ? error : new Error(String(error))
        agentSleep.dispose()
        console.error(`${appName} Terminal Host 启动失败：`, error)
      }
      const host = manager
      if (host)
        void (async () => {
          const generation = host.connectionGeneration
          const sessions = await host.request('list', [true])
          if (generation !== host.connectionGeneration) return
          for (const { agent } of sessions) {
            if (!agent) continue
            agentSleep.receive({ type: 'state', session: agent })
            desktopNotifications.notifications.receive({ type: 'state', session: agent })
          }
        })().catch(() => {
          // Runtime recovery resyncs Agent state. Inventory loss is not a Host startup failure.
        })
      const desktop = createAppWindow({
        appName,
        windowState: config.windowState,
        preferences: config.snapshot().preferences,
        lifecycle,
        rendererUnavailable: () => {
          void commitMessages.close()
          git?.close()
          fileWatches?.close()
          renderer.reset()
          cliInstallTerminals.detachAll()
          void manager?.detachAll().catch(() => {})
        },
      })
      window = desktop.window
      const updateMenu = () => {
        const bindings = config.snapshot().preferences.shortcuts
        desktop.setShortcuts(bindings)
        installMenu(
          appName,
          bindings,
          (shortcut) => {
            if (!lifecycle.exitPending && !lifecycle.exiting)
              renderer.send('app:shortcut', shortcut)
          },
          () => void lifecycle.requestExit(true),
        )
      }
      const common = { handle, config, manager: manager!, worktrees, lifecycle, renderer }
      git = registerGitIPC({ ...common, sourceControl, codeHosting, commitMessages })
      fileWatches = registerFilesIPC(common)
      workspacePorts = registerPortsIPC(common)
      registerAccountsIPC(handle, accounts, usageScheduler)
      usageAnalytics = registerAnalyticsIPC(handle, paths.modelPricing, paths.usageAnalyticsCache)
      registerCodeHostingIPC({ ...common, codeHosting, git })
      registerAgentsIPC({ ...common, agentClis, cliInstallTerminals, getWindow })
      registerTerminalIPC({ ...common, agentClis, trusted })
      registerSettingsIPC({
        handle,
        config,
        manager: common.manager,
        agentSleep,
        fileWatches,
        usageScheduler,
        updateWindowBackground: desktop.updateBackground,
        updateMenu,
      })
      registerWorkspaceIPC({
        ...common,
        worktreeSetups,
        git,
        getWindow,
        warning,
        initialBoundsReady: desktop.initialBoundsReady,
      })
      desktopNotifications.registerIPC(handle)
      desktop.registerIPC(handle, trusted)
      handle('app:confirm-response', (id: unknown, confirmed: unknown) =>
        renderer.reply(id, confirmed),
      )
      handle('app:exit-layout', (id: unknown, layout: unknown) =>
        renderer.replyExitLayout(id, layout),
      )
      handle('app:force-exit', () => lifecycle.requestForceExit())
      const showMainWindow = () => {
        if (!window || window.isDestroyed()) return
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
      }
      appTray = createAppTray({
        appName,
        showWindow: showMainWindow,
        openSettings: () => {
          if (!lifecycle.exitPending && !lifecycle.exiting)
            renderer.send('app:shortcut', 'settings')
        },
        stopAllAndQuit: () => void lifecycle.requestExit(true),
      })
      updateMenu()
      if (devURL) await window.loadURL(devURL)
      else await window.loadFile(rendererFile)
    } catch (error) {
      agentSleep.dispose()
      console.error(`${appName} 启动失败：`, error)
      let detail = String(error)
      while (!lifecycle.exiting) {
        await dialog.showMessageBox({
          type: 'error',
          title: `${appName} 启动失败`,
          message: '应用无法启动',
          detail: `${detail}\n\n强制关闭将结束当前应用的终端、后台任务及 Terminal Host，未保存的内容可能丢失。`,
          buttons: ['强制关闭'],
          noLink: true,
        })
        try {
          await lifecycle.forceExit()
        } catch (cleanupError) {
          detail = `${String(error)}\n\n后台清理失败，应用暂未关闭，请重试。\n${String(cleanupError)}`
        }
      }
    }
  })()
}
