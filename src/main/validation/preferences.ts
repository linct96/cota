import { extname } from 'node:path'
import type { Preferences } from '../../shared/contracts'
import { DEFAULT_USAGE_REFRESH_SETTINGS, usageRefreshSettingsSchema } from '../../shared/accounts'
import type { HostTerminalPreferences } from '../host/host-protocol'
import { NOTIFICATION_SOUND_EXTENSIONS } from '../../shared/notification-sounds'
import type { NotificationSound } from '../../shared/notification-sounds'
import {
  DEFAULT_TERMINAL_APPEARANCE,
  terminalAppearanceSchema,
} from '../../shared/terminal-appearance'
import { validateShortcutBindings } from '../../shared/shortcuts'
import {
  DEFAULT_DARK_THEME,
  DEFAULT_INTERFACE_COLORS,
  DEFAULT_LIGHT_THEME,
  darkThemePresetSchema,
  interfaceColorsSchema,
  lightThemePresetSchema,
} from '../../shared/interface-colors'
import { absolutePath } from './paths'
import { savedQuickCommands, workspaceOpeners } from './commands'

function notificationSoundPreference(value: unknown): NotificationSound {
  if (value === 'system' || value === 'none') return value
  // Removed bundled sounds fall back without invalidating the rest of an existing config.
  if (
    typeof value === 'string' &&
    ['two-tone', 'bong', 'thump', 'blip', 'sonar', 'blop', 'ding', 'clack', 'beep'].includes(value)
  )
    return 'system'
  if (value && typeof value === 'object' && 'path' in value) {
    const path = absolutePath(value.path)
    if (
      NOTIFICATION_SOUND_EXTENSIONS.some(
        (extension) => `.${extension}` === extname(path).toLowerCase(),
      )
    )
      return { path }
  }
  throw new Error('通知提示音选项无效。')
}

function terminalShellPath(value: unknown): string | null {
  return value === null ? null : absolutePath(value)
}

export function terminalScrollback(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1000 || value > 20000)
    throw new Error('Scrollback 必须是 1,000–20,000 之间的整数。')
  return value
}

export function hostTerminalPreferences(value: unknown): HostTerminalPreferences {
  if (!value || typeof value !== 'object') throw new Error('设置格式无效。')
  const settings = value as Record<keyof HostTerminalPreferences, unknown>
  return {
    shellPath: terminalShellPath(settings.shellPath),
    scrollback: terminalScrollback(settings.scrollback),
    quickCommands: savedQuickCommands(settings.quickCommands),
  }
}

export function preferences(value: unknown): Preferences {
  if (!value || typeof value !== 'object') throw new Error('设置格式无效。')
  const {
    theme = 'system',
    lightTheme = DEFAULT_LIGHT_THEME,
    darkTheme = DEFAULT_DARK_THEME,
    notificationsEnabled = true,
    notificationSound = 'system',
    turnCompleteNotification = 'unfocused',
    interfaceColors = DEFAULT_INTERFACE_COLORS,
    terminalAppearance = DEFAULT_TERMINAL_APPEARANCE,
    fileExplorer = { showIgnored: true, followSymlinks: true },
    fileIconTheme = 'default',
    shortcuts = {},
    shellName,
    shellPath,
    scrollback,
    openWith,
    quickCommands = [],
    preferredOpenerId,
    terminalGpuAcceleration = 'auto',
    preventSleep = true,
    reusePreviewTabs = true,
    confirmCloseRunningTerminal = true,
    usageRefresh = DEFAULT_USAGE_REFRESH_SETTINGS,
    commitMessagePrompt = '',
  } = value as Record<keyof Preferences, unknown>
  if (theme !== 'system' && theme !== 'light' && theme !== 'dark') throw new Error('主题选项无效。')
  // Removed presets fall back to the default base preset without invalidating saved configs.
  const normalizedLightTheme = lightTheme === 'dimmed' ? DEFAULT_LIGHT_THEME : lightTheme
  const normalizedDarkTheme = darkTheme === 'dimmed' ? DEFAULT_DARK_THEME : darkTheme
  const parsedLightTheme = lightThemePresetSchema.safeParse(normalizedLightTheme)
  if (!parsedLightTheme.success) throw new Error('浅色主题选项无效。')
  const parsedDarkTheme = darkThemePresetSchema.safeParse(normalizedDarkTheme)
  if (!parsedDarkTheme.success) throw new Error('深色主题选项无效。')
  if (fileIconTheme !== 'default' && fileIconTheme !== 'material')
    throw new Error('文件图标主题选项无效。')
  if (typeof preventSleep !== 'boolean') throw new Error('防休眠选项无效。')
  if (typeof reusePreviewTabs !== 'boolean') throw new Error('预览标签复用选项无效。')
  if (typeof confirmCloseRunningTerminal !== 'boolean') throw new Error('终端关闭确认选项无效。')
  if (typeof notificationsEnabled !== 'boolean') throw new Error('通知开关选项无效。')
  const sound = notificationSoundPreference(notificationSound)
  if (
    turnCompleteNotification !== 'never' &&
    turnCompleteNotification !== 'unfocused' &&
    turnCompleteNotification !== 'always'
  )
    throw new Error('轮次完成通知选项无效。')
  if (
    !fileExplorer ||
    typeof fileExplorer !== 'object' ||
    !('showIgnored' in fileExplorer) ||
    !('followSymlinks' in fileExplorer) ||
    typeof fileExplorer.showIgnored !== 'boolean' ||
    typeof fileExplorer.followSymlinks !== 'boolean'
  )
    throw new Error('文件浏览器选项无效。')
  if (
    typeof commitMessagePrompt !== 'string' ||
    commitMessagePrompt.length > 4000 ||
    commitMessagePrompt.includes('\0')
  )
    throw new Error('提交信息提示词最多 4,000 字符，不能包含空字符。')
  if (
    terminalGpuAcceleration !== 'auto' &&
    terminalGpuAcceleration !== 'on' &&
    terminalGpuAcceleration !== 'off'
  ) {
    throw new Error('GPU 加速选项无效。')
  }
  if (
    shellName != null &&
    (typeof shellName !== 'string' || shellName.length > 80 || /[\0\r\n]/.test(shellName))
  ) {
    throw new Error('Shell 名称不能包含换行且最多 80 字符。')
  }
  const validatedShellPath = terminalShellPath(shellPath)
  const validatedScrollback = terminalScrollback(scrollback)
  if (
    preferredOpenerId !== undefined &&
    (typeof preferredOpenerId !== 'string' || !/^[\w-]{1,64}$/.test(preferredOpenerId))
  )
    throw new Error('默认打开方式标识无效。')
  const appearance = terminalAppearanceSchema.parse(terminalAppearance)
  // Keep the effective light theme for configs that previously shared the dark theme.
  if (
    terminalAppearance &&
    typeof terminalAppearance === 'object' &&
    'separateLightTheme' in terminalAppearance &&
    terminalAppearance.separateLightTheme === false
  )
    appearance.themeLight = appearance.themeDark
  return {
    theme,
    lightTheme: parsedLightTheme.data,
    darkTheme: parsedDarkTheme.data,
    notificationsEnabled,
    notificationSound: sound,
    turnCompleteNotification,
    interfaceColors: interfaceColorsSchema.parse(interfaceColors),
    terminalAppearance: appearance,
    fileExplorer: {
      showIgnored: fileExplorer.showIgnored,
      followSymlinks: fileExplorer.followSymlinks,
    },
    fileIconTheme,
    shortcuts: validateShortcutBindings(shortcuts, process.platform),
    ...(preferredOpenerId === undefined ? {} : { preferredOpenerId }),
    terminalGpuAcceleration,
    preventSleep,
    reusePreviewTabs,
    confirmCloseRunningTerminal,
    usageRefresh: usageRefreshSettingsSchema.parse(usageRefresh),
    commitMessagePrompt: commitMessagePrompt.trim(),
    shellName: shellPath === null ? null : shellName?.trim() || null,
    shellPath: validatedShellPath,
    scrollback: validatedScrollback,
    openWith: workspaceOpeners(openWith),
    quickCommands: savedQuickCommands(quickCommands),
  }
}
