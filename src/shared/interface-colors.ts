import { z } from 'zod'

export const interfaceColorSchema = z
  .string()
  .regex(/^#[\da-f]{6}$/i, '请输入 #RRGGBB 格式的颜色。')
  .transform((value) => value.toLowerCase())

const colorOverridesSchema = z.object({
  primary: interfaceColorSchema.optional(),
  background: interfaceColorSchema.optional(),
  foreground: interfaceColorSchema.optional(),
})

export const interfaceColorsSchema = z.object({
  light: colorOverridesSchema.default({}),
  dark: colorOverridesSchema.default({}),
})

export const CUSTOM_THEME_PRESET = 'custom' as const

export const LIGHT_THEME_PRESETS = [
  {
    id: 'paper',
    label: '素白工作台',
    swatches: {
      shell: '#f5f5f5',
      canvas: '#ffffff',
      card: '#fbfbfb',
      accent: '#e9e9e9',
      primary: '#171717',
    },
  },
  {
    id: 'slate',
    label: '冰岩冷灰',
    swatches: {
      shell: '#e2ecf5',
      canvas: '#f8fcff',
      card: '#fcfeff',
      accent: '#d6e2ef',
      primary: '#1b2230',
    },
  },
  {
    id: 'warm',
    label: '暖陶米纸',
    swatches: {
      shell: '#f1ece6',
      canvas: '#fcf9f5',
      card: '#fefdfa',
      accent: '#eae3db',
      primary: '#26201a',
    },
  },
] as const

export const lightThemePresetSchema = z.enum(['paper', 'slate', 'warm', CUSTOM_THEME_PRESET])
export type LightThemePreset = z.infer<typeof lightThemePresetSchema>
export const DEFAULT_LIGHT_THEME: LightThemePreset = 'paper'

export function lightThemeWindowBackground(preset: LightThemePreset): string {
  return (
    LIGHT_THEME_PRESETS.find((entry) => entry.id === preset)?.swatches.shell ??
    LIGHT_THEME_PRESETS[0].swatches.shell
  )
}

export const DARK_THEME_PRESETS = [
  {
    id: 'graphite',
    label: '石墨工作台',
    swatches: {
      shell: '#191919',
      canvas: '#222222',
      card: '#282828',
      accent: '#333333',
      primary: '#e5e5e5',
    },
  },
  {
    id: 'slate',
    label: '冷岩板岩',
    swatches: {
      shell: '#181b21',
      canvas: '#20242a',
      card: '#262a31',
      accent: '#30353d',
      primary: '#e5e5e5',
    },
  },
  {
    id: 'warm',
    label: '暖炭陶灰',
    swatches: {
      shell: '#1e1b18',
      canvas: '#272421',
      card: '#2e2a26',
      accent: '#3a3531',
      primary: '#e5e5e5',
    },
  },
] as const

export const darkThemePresetSchema = z.enum(['graphite', 'slate', 'warm', CUSTOM_THEME_PRESET])
export type DarkThemePreset = z.infer<typeof darkThemePresetSchema>
export const DEFAULT_DARK_THEME: DarkThemePreset = 'graphite'

export function darkThemeWindowBackground(preset: DarkThemePreset): string {
  return (
    DARK_THEME_PRESETS.find((entry) => entry.id === preset)?.swatches.shell ??
    DARK_THEME_PRESETS[0].swatches.shell
  )
}

export type InterfaceColors = z.infer<typeof interfaceColorsSchema>
export type InterfaceColorRole = keyof InterfaceColors['light']
export const DEFAULT_INTERFACE_COLORS: InterfaceColors = { light: {}, dark: {} }
export const DEFAULT_BASE_INTERFACE_COLORS: Record<
  'light' | 'dark',
  Record<InterfaceColorRole, string>
> = {
  light: { primary: '#171717', background: '#ffffff', foreground: '#0a0a0a' },
  dark: { primary: '#e5e5e5', background: '#222222', foreground: '#eaeaea' },
}
