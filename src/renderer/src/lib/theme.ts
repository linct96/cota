import type { ThemePreference } from '../../../shared/contracts'
import {
  CUSTOM_THEME_PRESET,
  DEFAULT_BASE_INTERFACE_COLORS,
  DEFAULT_DARK_THEME,
  DEFAULT_INTERFACE_COLORS,
  DEFAULT_LIGHT_THEME,
  darkThemePresetSchema,
  interfaceColorsSchema,
  lightThemePresetSchema,
} from '../../../shared/interface-colors'
import type {
  DarkThemePreset,
  InterfaceColorRole,
  InterfaceColors,
  LightThemePreset,
} from '../../../shared/interface-colors'

const BASE_OKLCH_COLORS: Record<'light' | 'dark', Record<InterfaceColorRole, string>> = {
  light: {
    primary: 'oklch(0.205 0 0)',
    background: 'oklch(1 0 0)',
    foreground: 'oklch(0.145 0 0)',
  },
  dark: {
    primary: 'oklch(0.922 0 0)',
    background: 'oklch(0.252 0 0)',
    foreground: 'oklch(0.935 0 0)',
  },
}

let colorContext: CanvasRenderingContext2D | null | undefined
const baseColorCache: Partial<Record<'light' | 'dark', Record<InterfaceColorRole, string>>> = {}

export function resolveBaseThemeColor(mode: 'light' | 'dark', role: InterfaceColorRole): string {
  const cached = baseColorCache[mode]
  if (cached) return cached[role]
  if (typeof document === 'undefined') return DEFAULT_BASE_INTERFACE_COLORS[mode][role]
  colorContext ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!colorContext) return DEFAULT_BASE_INTERFACE_COLORS[mode][role]
  const resolved = {} as Record<InterfaceColorRole, string>
  for (const key of ['primary', 'background', 'foreground'] as const) {
    colorContext.clearRect(0, 0, 1, 1)
    colorContext.fillStyle = BASE_OKLCH_COLORS[mode][key]
    colorContext.fillRect(0, 0, 1, 1)
    const channels = colorContext.getImageData(0, 0, 1, 1).data
    resolved[key] =
      '#' +
      Array.from(channels.slice(0, 3), (channel) => channel.toString(16).padStart(2, '0')).join('')
  }
  baseColorCache[mode] = resolved
  return resolved[role]
}

function primaryForeground(color: string): '#000000' | '#ffffff' {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  const blackContrast = (luminance + 0.05) / 0.05
  const whiteContrast = 1.05 / (luminance + 0.05)
  return blackContrast >= whiteContrast ? '#000000' : '#ffffff'
}

export function applyDocumentTheme(
  theme: ThemePreference,
  colors: InterfaceColors = DEFAULT_INTERFACE_COLORS,
  darkTheme: DarkThemePreset = DEFAULT_DARK_THEME,
  lightTheme: LightThemePreset = DEFAULT_LIGHT_THEME,
): void {
  const dark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.classList.toggle('light', !dark)
  const parsedDarkTheme = darkThemePresetSchema.safeParse(darkTheme)
  const darkPreset = parsedDarkTheme.success ? parsedDarkTheme.data : DEFAULT_DARK_THEME
  if (dark && darkPreset !== DEFAULT_DARK_THEME && darkPreset !== CUSTOM_THEME_PRESET)
    root.dataset.darkTheme = darkPreset
  else delete root.dataset.darkTheme
  const parsedLightTheme = lightThemePresetSchema.safeParse(lightTheme)
  const lightPreset = parsedLightTheme.success ? parsedLightTheme.data : DEFAULT_LIGHT_THEME
  if (!dark && lightPreset !== DEFAULT_LIGHT_THEME && lightPreset !== CUSTOM_THEME_PRESET)
    root.dataset.lightTheme = lightPreset
  else delete root.dataset.lightTheme
  const activePreset = dark ? darkPreset : lightPreset
  const parsed = interfaceColorsSchema.safeParse(colors)
  const overrides =
    activePreset === CUSTOM_THEME_PRESET
      ? (parsed.success ? parsed.data : DEFAULT_INTERFACE_COLORS)[dark ? 'dark' : 'light']
      : {}
  const style = root.style
  for (const role of ['primary', 'background', 'foreground'] as const) {
    if (overrides[role]) style.setProperty(`--${role}`, overrides[role])
    else style.removeProperty(`--${role}`)
  }
  if (overrides.primary)
    style.setProperty('--primary-foreground', primaryForeground(overrides.primary))
  else style.removeProperty('--primary-foreground')
}

export function documentThemeSignature(): string {
  const root = document.documentElement
  return root.classList.contains('dark')
    ? `dark:${root.dataset.darkTheme ?? DEFAULT_DARK_THEME}`
    : `light:${root.dataset.lightTheme ?? DEFAULT_LIGHT_THEME}`
}

export function observeDocumentTheme(listener: () => void): () => void {
  let previous = documentThemeSignature()
  const observer = new MutationObserver(() => {
    const current = documentThemeSignature()
    if (current === previous) return
    previous = current
    listener()
  })
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-dark-theme', 'data-light-theme'],
  })
  return () => observer.disconnect()
}
