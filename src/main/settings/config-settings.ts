import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { DEFAULT_CONFIG } from '../../shared/contracts'
import type { AppConfig, Preferences } from '../../shared/contracts'
import { preferences } from '../validation/preferences'

export type ConfigFile = Omit<AppConfig, 'preferences' | 'layout' | 'worktreeRecords'> & {
  settings?: Sparse<ReturnType<typeof settingsFromPreferences>>
}

type Sparse<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: Sparse<T[K]> }
    : T

function settingsFromPreferences(value: Preferences) {
  return {
    general: {
      preventSleep: value.preventSleep,
      reusePreviewTabs: value.reusePreviewTabs,
      confirmCloseRunningTerminal: value.confirmCloseRunningTerminal,
    },
    notifications: {
      enabled: value.notificationsEnabled,
      sound: value.notificationSound,
      turnComplete: value.turnCompleteNotification,
    },
    appearance: {
      theme: value.theme,
      lightTheme: value.lightTheme,
      darkTheme: value.darkTheme,
      interfaceColors: value.interfaceColors,
    },
    terminal: {
      shellName: value.shellName,
      shellPath: value.shellPath,
      scrollback: value.scrollback,
      gpuAcceleration: value.terminalGpuAcceleration,
      appearance: value.terminalAppearance,
    },
    agents: { usageRefresh: value.usageRefresh },
    fileExplorer: { ...value.fileExplorer, iconTheme: value.fileIconTheme },
    sourceControl: { commitMessagePrompt: value.commitMessagePrompt },
    quickCommands: value.quickCommands,
    shortcuts: value.shortcuts,
    openWith: { openers: value.openWith, preferredOpenerId: value.preferredOpenerId },
  }
}

const defaultSettings = settingsFromPreferences(DEFAULT_CONFIG.preferences)

function fields(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function sparseFields(
  current: Record<string, unknown>,
  defaults: Record<string, unknown>,
  previous: Record<string, unknown> = {},
  saved: Record<string, unknown> = {},
): Record<string, unknown> | undefined {
  const entries = Object.entries(current).flatMap(([key, value]) => {
    if (value === undefined) return []
    const fallback = defaults[key]
    const explicit = Object.hasOwn(saved, key) ? saved[key] : undefined
    // A default already on disk is intentional until this setting changes in the app.
    const keepExplicit =
      isDeepStrictEqual(value, explicit) && isDeepStrictEqual(value, previous[key])
    const children = fields(value)
    const defaultChildren = fields(fallback)
    if (children && defaultChildren) {
      const sparse = sparseFields(
        children,
        defaultChildren,
        fields(previous[key]),
        fields(explicit),
      )
      return sparse ? [[key, sparse]] : keepExplicit ? [[key, value]] : []
    }
    return keepExplicit || !isDeepStrictEqual(value, fallback) ? [[key, value]] : []
  })
  return entries.length ? Object.fromEntries(entries) : undefined
}

export function writeConfigSettings(
  current: Preferences,
  previous: Preferences,
  saved: unknown,
): ConfigFile['settings'] {
  return sparseFields(
    settingsFromPreferences(current),
    defaultSettings,
    settingsFromPreferences(previous),
    fields(saved),
  )
}

const section = z.record(z.string(), z.unknown()).default({})
const settingsSchema = z.object({
  general: section,
  notifications: section,
  appearance: section,
  terminal: section,
  agents: section,
  fileExplorer: section,
  sourceControl: section,
  quickCommands: z.unknown().optional(),
  shortcuts: z.unknown().optional(),
  openWith: section,
})

export function readConfigSettings(value: unknown): Preferences {
  const settings = settingsSchema.parse(value === undefined ? {} : value)
  const defaults = DEFAULT_CONFIG.preferences
  const { shellPath = defaults.shellPath, scrollback = defaults.scrollback } = settings.terminal
  const { openers = defaults.openWith, preferredOpenerId } = settings.openWith
  const {
    showIgnored = defaults.fileExplorer.showIgnored,
    followSymlinks = defaults.fileExplorer.followSymlinks,
  } = settings.fileExplorer
  return preferences({
    preventSleep: settings.general.preventSleep,
    reusePreviewTabs: settings.general.reusePreviewTabs,
    confirmCloseRunningTerminal: settings.general.confirmCloseRunningTerminal,
    notificationsEnabled: settings.notifications.enabled,
    notificationSound: settings.notifications.sound,
    turnCompleteNotification: settings.notifications.turnComplete,
    theme: settings.appearance.theme,
    lightTheme: settings.appearance.lightTheme,
    darkTheme: settings.appearance.darkTheme,
    interfaceColors: settings.appearance.interfaceColors,
    shellName: settings.terminal.shellName,
    shellPath,
    scrollback,
    terminalGpuAcceleration: settings.terminal.gpuAcceleration,
    terminalAppearance: {
      ...defaults.terminalAppearance,
      ...section.parse(settings.terminal.appearance),
    },
    usageRefresh: { ...defaults.usageRefresh, ...section.parse(settings.agents.usageRefresh) },
    fileExplorer: { showIgnored, followSymlinks },
    fileIconTheme: settings.fileExplorer.iconTheme,
    commitMessagePrompt: settings.sourceControl.commitMessagePrompt,
    quickCommands: settings.quickCommands,
    shortcuts: settings.shortcuts,
    openWith: openers,
    preferredOpenerId,
  })
}
