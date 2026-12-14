import { BrowserWindow, app, ipcMain, nativeTheme, screen } from 'electron'
import { join } from 'node:path'
import type { WindowState } from '../settings/config-store'
import type { Preferences } from '../../shared/contracts'
import {
  darkThemeWindowBackground,
  lightThemeWindowBackground,
} from '../../shared/interface-colors'
import type { DarkThemePreset, LightThemePreset } from '../../shared/interface-colors'
import { isTerminalMenuShortcut } from '../../shared/shortcuts'
import type { ShortcutBindings } from '../../shared/shortcuts'
import type { IpcHandler, TrustedIPC } from './ipc'
import type { AppLifecycle } from './lifecycle'

export function createAppWindow(options: {
  appName: string
  windowState?: WindowState
  preferences: Preferences
  lifecycle: AppLifecycle
  rendererUnavailable: () => void
}) {
  const { appName, preferences, lifecycle, windowState } = options
  let currentLightTheme: LightThemePreset = preferences.lightTheme
  let currentDarkTheme: DarkThemePreset = preferences.darkTheme
  const background = () =>
    nativeTheme.shouldUseDarkColors
      ? darkThemeWindowBackground(currentDarkTheme)
      : lightThemeWindowBackground(currentLightTheme)
  const minWidth = 760
  const minHeight = 480
  const workArea = screen.getPrimaryDisplay().workAreaSize
  const window = new BrowserWindow({
    width: Math.max(minWidth, Math.min(windowState?.width ?? 1180, workArea.width)),
    height: Math.max(minHeight, Math.min(windowState?.height ?? 780, workArea.height)),
    minWidth,
    minHeight,
    backgroundColor: background(),
    show: false,
    acceptFirstMouse: true,
    // On macOS Chromium otherwise hides the pointer regardless of the terminal setting.
    disableAutoHideCursor: process.platform === 'darwin',
    title: appName,
    ...(process.platform !== 'darwin' ? { icon: join(__dirname, '../../resources/icon.png') } : {}),
    titleBarStyle:
      process.platform === 'darwin' || process.platform === 'win32' ? 'hidden' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 14 } } : {}),
    autoHideMenuBar: process.platform === 'win32',
    webPreferences: {
      additionalArguments: [
        `--cota-home-directory=${encodeURIComponent(app.getPath('home'))}`,
        `--cota-theme=${preferences.theme}`,
        `--cota-light-theme=${preferences.lightTheme}`,
        `--cota-dark-theme=${preferences.darkTheme}`,
        `--cota-interface-colors=${JSON.stringify(preferences.interfaceColors)}`,
      ],
      preload: join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  })
  let terminalInputFocused = false
  let shortcutRecording = false
  let menuShortcuts: ShortcutBindings = preferences.shortcuts
  const contents = window.webContents
  contents.on('before-input-event', (_event, input) => {
    contents.setIgnoreMenuShortcuts(
      shortcutRecording ||
        (terminalInputFocused &&
          isTerminalMenuShortcut(
            {
              key: input.key,
              code: input.code,
              ctrlKey: input.control,
              altKey: input.alt,
              shiftKey: input.shift,
              metaKey: input.meta,
            },
            menuShortcuts,
            process.platform,
          )),
    )
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  )
  contents.session.setPermissionCheckHandler(() => false)
  const sendMaximized = () => {
    if (!contents.isDestroyed()) contents.send('window:maximized-changed', window.isMaximized())
  }
  window.on('maximize', sendMaximized)
  window.on('unmaximize', sendMaximized)
  window.on('close', (event) => {
    if (!lifecycle.exiting) {
      event.preventDefault()
      void lifecycle.requestExit()
    }
  })
  const rendererUnavailable = () => {
    terminalInputFocused = false
    shortcutRecording = false
    options.rendererUnavailable()
  }
  contents.on('did-start-navigation', (details) => {
    // Hash routes keep the same renderer and its confirmation listener alive.
    if (details.isMainFrame && !details.isSameDocument) rendererUnavailable()
  })
  contents.on('render-process-gone', rendererUnavailable)
  contents.on('destroyed', rendererUnavailable)
  // A restored TUI must not see the normal bounds before the maximized window.
  const initialBoundsReady = new Promise<void>((resolve) => {
    if (!windowState?.maximized) resolve()
    window.once('ready-to-show', () => {
      if (windowState?.maximized) {
        window.maximize()
        if (window.isMaximized()) resolve()
        else {
          // Some window managers ignore maximize or report it asynchronously.
          const fallback = setTimeout(resolve, 1000)
          window.once('maximize', () => {
            clearTimeout(fallback)
            resolve()
          })
        }
      }
      window.show()
    })
  })
  const updateBackground = (themes?: {
    lightTheme?: LightThemePreset
    darkTheme?: DarkThemePreset
  }) => {
    if (themes?.lightTheme) currentLightTheme = themes.lightTheme
    if (themes?.darkTheme) currentDarkTheme = themes.darkTheme
    if (!window.isDestroyed()) window.setBackgroundColor(background())
  }
  nativeTheme.on('updated', () => updateBackground())

  return {
    window,
    initialBoundsReady,
    updateBackground,
    setShortcuts(bindings: ShortcutBindings) {
      menuShortcuts = bindings
    },
    registerIPC(handle: IpcHandler, trusted: TrustedIPC) {
      handle('window:is-maximized', () => window.isMaximized())
      ipcMain.on('shortcuts:recording', (event, recording: unknown) => {
        trusted(event)
        if (typeof recording !== 'boolean') return
        shortcutRecording = recording
        event.sender.setIgnoreMenuShortcuts(recording)
      })
      ipcMain.on('shortcuts:terminal-focus', (event, focused: unknown) => {
        trusted(event)
        if (typeof focused === 'boolean') terminalInputFocused = focused
      })
      for (const [channel, action] of [
        ['window:minimize', () => window.minimize()],
        [
          'window:toggle-maximize',
          () => {
            if (window.isMaximized()) window.unmaximize()
            else window.maximize()
          },
        ],
        // Enter the existing exit guard directly; Windows IPC-triggered close events can be unreliable.
        ['app:close-window', () => void lifecycle.requestExit()],
      ] as const) {
        ipcMain.on(channel, (event) => {
          try {
            trusted(event)
            if (!window.isDestroyed()) action()
          } catch {
            /* No capabilities for other frames. */
          }
        })
      }
    },
  }
}
