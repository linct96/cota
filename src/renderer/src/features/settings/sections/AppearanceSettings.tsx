import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useForm } from '@tanstack/react-form'
import { z } from 'zod'
import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { useWorkspace } from '@/state/workspace'
import type { Preferences, ThemePreference } from '../../../../../shared/contracts'
import {
  CUSTOM_THEME_PRESET,
  DARK_THEME_PRESETS,
  LIGHT_THEME_PRESETS,
  interfaceColorSchema,
} from '../../../../../shared/interface-colors'
import type {
  DarkThemePreset,
  InterfaceColorRole,
  InterfaceColors,
  LightThemePreset,
} from '../../../../../shared/interface-colors'
import {
  applyDocumentTheme,
  documentThemeSignature,
  observeDocumentTheme,
  resolveBaseThemeColor,
} from '@/lib/theme'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ColorInput } from '@/components/ui/color-input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

type AppearanceMode = 'light' | 'dark'
type PendingModeOverrides = Partial<Record<InterfaceColorRole, string | null>>
type PendingOverrides = Record<AppearanceMode, PendingModeOverrides>

const COLOR_ROLES: readonly InterfaceColorRole[] = ['primary', 'background', 'foreground']
const COLOR_FIELDS: readonly { role: InterfaceColorRole; label: string }[] = [
  { role: 'primary', label: '主题色' },
  { role: 'background', label: '背景色' },
  { role: 'foreground', label: '前景色' },
]
const COLOR_DEBOUNCE_MS = 250

const colorInputSchema = z
  .string()
  .trim()
  .pipe(interfaceColorSchema.or(z.literal('')))
  .optional()

const EMPTY_PENDING_OVERRIDES: PendingOverrides = { light: {}, dark: {} }

interface ThemeOptionItem<T extends string> {
  id: T
  label: string
  swatches: {
    shell: string
    canvas: string
    card: string
    accent: string
    primary: string
    foreground?: string
  }
}

function mergeInterfaceColors(base: InterfaceColors, pending: PendingOverrides): InterfaceColors {
  const next: InterfaceColors = {
    light: { ...base.light },
    dark: { ...base.dark },
  }
  for (const mode of ['light', 'dark'] as const) {
    for (const role of COLOR_ROLES) {
      const value = pending[mode][role]
      if (value === null) delete next[mode][role]
      else if (typeof value === 'string') next[mode][role] = value
    }
  }
  return next
}

function hasPendingOverrides(pending: PendingOverrides): boolean {
  return COLOR_ROLES.some(
    (role) => pending.light[role] !== undefined || pending.dark[role] !== undefined,
  )
}

function syncFormFields(
  formApi: {
    getFieldValue: (name: `${AppearanceMode}.${InterfaceColorRole}`) => string | undefined
    setFieldValue: (
      name: `${AppearanceMode}.${InterfaceColorRole}`,
      value: string | undefined,
    ) => void
  },
  nextColors: InterfaceColors,
  pending: PendingOverrides,
) {
  for (const mode of ['light', 'dark'] as const) {
    for (const role of COLOR_ROLES) {
      if (pending[mode][role] !== undefined) continue
      const target = nextColors[mode][role]
      if (formApi.getFieldValue(`${mode}.${role}`) !== target) {
        formApi.setFieldValue(`${mode}.${role}`, target)
      }
    }
  }
}

function ThemeOptionGrid<TOption extends string>({
  tone,
  title,
  options,
  value,
  disabled,
  error,
  onChange,
}: {
  tone: AppearanceMode
  title: string
  options: readonly ThemeOptionItem<TOption>[]
  value: TOption
  disabled: boolean
  error?: string
  onChange: (value: TOption) => void
}) {
  const prefix = `appearance-${tone}-theme`
  const titleId = `${prefix}-title`
  const errorId = `${prefix}-error`
  const lightTone = tone === 'light'

  return (
    <section className={`${prefix}-section flex flex-col gap-2.5`} aria-labelledby={titleId}>
      <h2 id={titleId} className={`${prefix}-title settings-section-title`}>
        {title}
      </h2>
      <fieldset
        className={`${prefix}-grid grid grid-cols-2 gap-2.5 border-0 p-0 sm:grid-cols-4`}
        aria-labelledby={titleId}
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        disabled={disabled}
      >
        {options.map((option) => {
          const selected = value === option.id
          return (
            <label
              key={option.id}
              data-selected={selected}
              className={cn(
                `${prefix}-option group flex cursor-pointer flex-col gap-2 rounded-lg border bg-background p-2.5 text-left transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50`,
                selected
                  ? 'border-foreground/35 bg-accent/40 ring-1 ring-foreground/15'
                  : 'border-border hover:border-foreground/20 hover:bg-muted/30',
              )}
            >
              <input
                type="radio"
                name={prefix}
                value={option.id}
                checked={selected}
                disabled={disabled}
                className={`${prefix}-input sr-only`}
                onChange={() => onChange(option.id)}
              />
              <div
                className={cn(
                  `${prefix}-preview flex h-12 w-full overflow-hidden rounded-md border`,
                  lightTone ? 'border-black/10 dark:border-white/15' : 'border-white/10',
                )}
                style={{ backgroundColor: option.swatches.shell }}
                aria-hidden="true"
              >
                <div
                  className={`${prefix}-preview-rail flex w-2.5 shrink-0 flex-col items-center gap-1 pt-2`}
                >
                  <span
                    className={cn('size-1 rounded-full', lightTone ? 'bg-black/25' : 'bg-white/35')}
                  />
                  <span
                    className={cn('size-1 rounded-full', lightTone ? 'bg-black/15' : 'bg-white/20')}
                  />
                </div>
                <div
                  className={cn(
                    `${prefix}-preview-canvas mt-2 flex flex-1 flex-col overflow-hidden rounded-tl-md border-t border-l`,
                    lightTone ? 'border-black/10' : 'border-white/10',
                  )}
                  style={{ backgroundColor: option.swatches.canvas }}
                >
                  <div
                    className={cn(
                      `${prefix}-preview-header flex h-3.5 items-center gap-1 border-b px-1.5`,
                      lightTone ? 'border-black/10' : 'border-white/10',
                    )}
                    style={{ backgroundColor: option.swatches.card }}
                  >
                    <span
                      className="h-1.5 w-6 rounded-xs"
                      style={{ backgroundColor: option.swatches.primary }}
                    />
                  </div>
                  <div
                    className={`${prefix}-preview-lines flex flex-1 flex-col justify-center gap-1 px-1.5`}
                  >
                    <span
                      className={cn(
                        'h-1 w-3/4 rounded-full',
                        !option.swatches.foreground && (lightTone ? 'bg-black/22' : 'bg-white/25'),
                      )}
                      style={
                        option.swatches.foreground
                          ? { backgroundColor: option.swatches.foreground, opacity: 0.35 }
                          : undefined
                      }
                    />
                    <span
                      className={cn(
                        'h-1 w-1/2 rounded-full',
                        !option.swatches.foreground && (lightTone ? 'bg-black/12' : 'bg-white/15'),
                      )}
                      style={
                        option.swatches.foreground
                          ? { backgroundColor: option.swatches.foreground, opacity: 0.2 }
                          : undefined
                      }
                    />
                  </div>
                </div>
              </div>
              <div className={`${prefix}-meta flex items-center justify-between gap-1.5`}>
                <span className={`${prefix}-label truncate text-xs font-medium text-foreground`}>
                  {option.label}
                </span>
                {selected && (
                  <Check
                    className={`${prefix}-check size-3.5 shrink-0 text-foreground`}
                    aria-hidden="true"
                  />
                )}
              </div>
            </label>
          )
        })}
      </fieldset>
      {error && (
        <p id={errorId} className={`${prefix}-error text-xs text-destructive`} role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

export function AppearanceSettings() {
  const theme = useWorkspace((state) => state.preferences.theme)
  const lightTheme = useWorkspace((state) => state.preferences.lightTheme)
  const darkTheme = useWorkspace((state) => state.preferences.darkTheme)
  const colors = useWorkspace((state) => state.preferences.interfaceColors)
  const ready = useWorkspace((state) => state.ready)
  const themeSignature = useSyncExternalStore(observeDocumentTheme, documentThemeSignature)
  const activeMode: AppearanceMode = themeSignature.startsWith('dark:') ? 'dark' : 'light'

  const [editMode, setEditMode] = useState<AppearanceMode>(activeMode)
  const [prevActiveMode, setPrevActiveMode] = useState<AppearanceMode>(activeMode)
  if (activeMode !== prevActiveMode) {
    setPrevActiveMode(activeMode)
    setEditMode(activeMode)
  }

  const form = useForm({ defaultValues: colors })
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const [pendingOverrides, setPendingOverrides] =
    useState<PendingOverrides>(EMPTY_PENDING_OVERRIDES)
  const pendingOverridesRef = useRef<PendingOverrides>(EMPTY_PENDING_OVERRIDES)
  const debounceTimerRef = useRef<number | undefined>(undefined)
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const flushOnUnmountRef = useRef<() => void>(() => {})

  useEffect(() => {
    syncFormFields(form, colors, pendingOverridesRef.current)
  }, [colors, form])

  function clearSavedPendingEntries(snapshot: PendingOverrides): PendingOverrides {
    const current = pendingOverridesRef.current
    const next: PendingOverrides = { light: {}, dark: {} }
    for (const mode of ['light', 'dark'] as const) {
      for (const role of COLOR_ROLES) {
        if (current[mode][role] !== undefined && current[mode][role] !== snapshot[mode][role]) {
          next[mode][role] = current[mode][role]
        }
      }
    }
    pendingOverridesRef.current = next
    setPendingOverrides(next)
    return next
  }

  async function queueSave(
    field: string,
    update: (preferences: Preferences) => Preferences,
    onFailure?: () => void,
  ) {
    if (!useWorkspace.getState().ready) return
    const operation = saveQueueRef.current.then(async () => {
      setErrors((previous) => ({ ...previous, [field]: undefined }))
      try {
        const state = useWorkspace.getState()
        const next = update(state.preferences)
        if (next !== state.preferences) await state.savePreferences(next)
      } catch (cause) {
        onFailure?.()
        setErrors((previous) => ({
          ...previous,
          [field]: cause instanceof Error ? cause.message : '保存失败，请重试。',
        }))
      }
    })
    saveQueueRef.current = operation
    await operation
  }

  function persistPendingColors() {
    const snapshot = pendingOverridesRef.current
    if (!hasPendingOverrides(snapshot)) return
    void queueSave(
      'interfaceColors',
      (preferences) => ({
        ...preferences,
        interfaceColors: mergeInterfaceColors(preferences.interfaceColors, snapshot),
      }),
      () => {
        const remaining = clearSavedPendingEntries(snapshot)
        const state = useWorkspace.getState()
        const reverted = mergeInterfaceColors(state.preferences.interfaceColors, remaining)
        applyDocumentTheme(
          state.preferences.theme,
          reverted,
          state.preferences.darkTheme,
          state.preferences.lightTheme,
        )
        syncFormFields(form, state.preferences.interfaceColors, remaining)
      },
    ).then(() => {
      clearSavedPendingEntries(snapshot)
    })
  }

  function flushPendingColors() {
    if (debounceTimerRef.current !== undefined) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = undefined
    }
    persistPendingColors()
  }

  useEffect(() => {
    flushOnUnmountRef.current = () => {
      if (debounceTimerRef.current === undefined) return
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = undefined
      persistPendingColors()
    }
  })

  useEffect(() => () => flushOnUnmountRef.current(), [])

  function effectiveColor(mode: AppearanceMode, role: InterfaceColorRole): string | undefined {
    const pending = pendingOverrides[mode][role]
    if (pending !== undefined) return pending ?? undefined
    return colors[mode][role]
  }

  function commitColorChange(
    targetMode: AppearanceMode,
    role: InterfaceColorRole,
    color: string | undefined,
    immediate: boolean,
  ) {
    const nextPending: PendingOverrides = {
      ...pendingOverridesRef.current,
      [targetMode]: {
        ...pendingOverridesRef.current[targetMode],
        [role]: color ?? null,
      },
    }
    pendingOverridesRef.current = nextPending
    setPendingOverrides(nextPending)

    const state = useWorkspace.getState()
    const previewColors = mergeInterfaceColors(state.preferences.interfaceColors, nextPending)
    applyDocumentTheme(
      state.preferences.theme,
      previewColors,
      state.preferences.darkTheme,
      state.preferences.lightTheme,
    )

    if (debounceTimerRef.current !== undefined) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = undefined
    }
    if (immediate) persistPendingColors()
    else debounceTimerRef.current = window.setTimeout(flushPendingColors, COLOR_DEBOUNCE_MS)
  }

  function resetModeColors(targetMode: AppearanceMode) {
    const nextModePending: PendingModeOverrides = {}
    for (const role of COLOR_ROLES) {
      form.setFieldValue(`${targetMode}.${role}`, undefined)
      nextModePending[role] = null
    }
    const nextPending: PendingOverrides = {
      ...pendingOverridesRef.current,
      [targetMode]: nextModePending,
    }
    pendingOverridesRef.current = nextPending
    setPendingOverrides(nextPending)

    const state = useWorkspace.getState()
    const previewColors = mergeInterfaceColors(state.preferences.interfaceColors, nextPending)
    applyDocumentTheme(
      state.preferences.theme,
      previewColors,
      state.preferences.darkTheme,
      state.preferences.lightTheme,
    )

    if (debounceTimerRef.current !== undefined) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = undefined
    }
    persistPendingColors()
  }

  function changeTheme(value: ThemePreference) {
    if (value === theme) return
    flushPendingColors()
    void queueSave('theme', (preferences) => ({ ...preferences, theme: value }))
  }

  function changeThemePreset<TMode extends AppearanceMode>(
    targetMode: TMode,
    value: Preferences[TMode extends 'light' ? 'lightTheme' : 'darkTheme'],
  ) {
    const presetKey = targetMode === 'light' ? 'lightTheme' : 'darkTheme'
    const current = targetMode === 'light' ? lightTheme : darkTheme
    if (value === current) return
    flushPendingColors()
    void queueSave(presetKey, (preferences) => ({ ...preferences, [presetKey]: value }))
  }

  function buildThemeOptions(targetMode: AppearanceMode): ThemeOptionItem<string>[] {
    const presets = targetMode === 'light' ? LIGHT_THEME_PRESETS : DARK_THEME_PRESETS
    const base = presets[0].swatches
    const customPrimary = effectiveColor(targetMode, 'primary')
    const customBackground = effectiveColor(targetMode, 'background')
    const customForeground = effectiveColor(targetMode, 'foreground')

    return [
      ...presets.map((preset) => ({
        id: preset.id,
        label: preset.label,
        swatches: preset.swatches,
      })),
      {
        id: CUSTOM_THEME_PRESET,
        label: '自定义',
        swatches: {
          shell: base.shell,
          canvas: customBackground ?? base.canvas,
          card: customBackground ?? base.card,
          accent: base.accent,
          primary: customPrimary ?? base.primary,
          foreground: customForeground,
        },
      },
    ]
  }

  function renderModePanel(targetMode: AppearanceMode) {
    const selectedPreset = targetMode === 'light' ? lightTheme : darkTheme
    const presetKey = targetMode === 'light' ? 'lightTheme' : 'darkTheme'
    const isCustomSelected = selectedPreset === CUSTOM_THEME_PRESET
    const hasCustomColors = COLOR_ROLES.some((role) => Boolean(effectiveColor(targetMode, role)))

    return (
      <div className={`appearance-mode-panel appearance-${targetMode}-panel flex flex-col gap-5`}>
        <ThemeOptionGrid
          tone={targetMode}
          title={targetMode === 'light' ? '浅色方案' : '深色方案'}
          options={buildThemeOptions(targetMode)}
          value={selectedPreset}
          disabled={!ready}
          error={errors[presetKey]}
          onChange={(value) => {
            if (targetMode === 'light') changeThemePreset('light', value as LightThemePreset)
            else changeThemePreset('dark', value as DarkThemePreset)
          }}
        />

        {isCustomSelected && (
          <section
            className="appearance-colors-section flex flex-col gap-2.5"
            aria-labelledby={`appearance-${targetMode}-colors-title`}
          >
            <div className="appearance-colors-header flex items-center justify-between gap-2">
              <h2
                id={`appearance-${targetMode}-colors-title`}
                className="appearance-colors-title settings-section-title"
              >
                自定义配色
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="appearance-colors-reset-all text-muted-foreground hover:text-foreground"
                disabled={!ready || !hasCustomColors}
                onClick={() => resetModeColors(targetMode)}
              >
                全部重置
              </Button>
            </div>
            <div className="appearance-color-grid grid grid-cols-1 gap-3 sm:grid-cols-3">
              {COLOR_FIELDS.map(({ role, label }) => (
                <form.Field
                  key={`${targetMode}.${role}`}
                  name={`${targetMode}.${role}`}
                  validators={{ onChange: colorInputSchema }}
                >
                  {(field) => {
                    const invalid = field.state.meta.errors.length > 0
                    const saveError = errors.interfaceColors
                    const errorId = `appearance-${targetMode}-${role}-error`
                    const baseColor = resolveBaseThemeColor(targetMode, role)
                    const activeOverride = effectiveColor(targetMode, role)
                    const isCustom = Boolean(activeOverride)

                    const errorMessage =
                      (invalid ? undefined : saveError) ||
                      [
                        ...new Set(
                          field.state.meta.errors.map((error) => error?.message).filter(Boolean),
                        ),
                      ].join(' ')

                    return (
                      <Card
                        size="sm"
                        className="appearance-color-row justify-between px-4 data-[invalid=true]:ring-destructive/40"
                        data-invalid={invalid || !!saveError}
                      >
                        <div className="appearance-color-text flex min-w-0 flex-col gap-1">
                          <div className="appearance-color-heading flex items-center justify-between gap-2">
                            <label
                              htmlFor={`appearance-${targetMode}-${role}`}
                              className="appearance-color-label text-xs leading-5 font-medium text-foreground"
                            >
                              {label}
                            </label>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="appearance-color-clear text-muted-foreground hover:text-foreground"
                              disabled={!ready || !isCustom}
                              onClick={() => {
                                field.handleChange(undefined)
                                commitColorChange(targetMode, role, undefined, true)
                              }}
                            >
                              重置
                            </Button>
                          </div>
                        </div>
                        <div className="appearance-color-control flex min-w-0 flex-col gap-1.5 pt-1">
                          <ColorInput
                            id={`appearance-${targetMode}-${role}`}
                            className="appearance-color-input w-full justify-between"
                            value={field.state.value !== undefined ? field.state.value : baseColor}
                            fallbackColor={baseColor}
                            pickerLabel={`选择${label}`}
                            placeholder="默认"
                            disabled={!ready}
                            aria-invalid={invalid || !!saveError}
                            aria-describedby={invalid || saveError ? errorId : undefined}
                            onBlur={() => {
                              const value = field.state.value
                              field.handleBlur()
                              if (value === '') {
                                field.handleChange(undefined)
                                if (activeOverride !== undefined) {
                                  commitColorChange(targetMode, role, undefined, true)
                                }
                                return
                              }
                              const parsed = colorInputSchema.safeParse(value)
                              if (parsed.success && parsed.data === baseColor) {
                                field.handleChange(undefined)
                              }
                              if (saveError && parsed.success) {
                                const normalized =
                                  parsed.data && parsed.data !== baseColor ? parsed.data : undefined
                                commitColorChange(targetMode, role, normalized, true)
                              }
                            }}
                            onValueChange={(value) => {
                              field.handleChange(value)
                              const parsed = colorInputSchema.safeParse(value)
                              if (!parsed.success) return
                              const normalized =
                                parsed.data && parsed.data !== baseColor ? parsed.data : undefined
                              commitColorChange(targetMode, role, normalized, false)
                            }}
                          />
                          {errorMessage && (
                            <p
                              id={errorId}
                              className="appearance-color-error text-xs text-destructive"
                              role="alert"
                            >
                              {errorMessage}
                            </p>
                          )}
                        </div>
                      </Card>
                    )
                  }}
                </form.Field>
              ))}
            </div>
          </section>
        )}
      </div>
    )
  }

  return (
    <section
      className="appearance-settings flex flex-col gap-6"
      aria-labelledby="appearance-settings-title"
    >
      <header className="appearance-settings-header border-b pb-4">
        <h1
          id="appearance-settings-title"
          className="appearance-settings-title settings-page-title"
        >
          外观
        </h1>
      </header>

      <Card size="sm" className="appearance-settings-card">
        <div
          className="appearance-theme-row flex min-h-7 w-full min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 data-[invalid=true]:text-destructive"
          data-invalid={!!errors.theme}
        >
          <p
            id="appearance-theme-label"
            className="appearance-theme-label text-xs leading-5 font-medium text-foreground"
          >
            模式
          </p>
          <div className="appearance-theme-control flex min-w-0 flex-col gap-2">
            <ToggleGroup
              className="appearance-theme-options"
              variant="outline"
              spacing={0}
              value={[theme]}
              disabled={!ready}
              aria-labelledby="appearance-theme-label"
              aria-describedby={errors.theme ? 'appearance-theme-error' : undefined}
              aria-invalid={!!errors.theme}
              onValueChange={([value]) => {
                if (value === 'system' || value === 'light' || value === 'dark') changeTheme(value)
              }}
            >
              <ToggleGroupItem className="appearance-theme-option" value="system">
                <Monitor className="appearance-theme-icon" aria-hidden="true" />
                自动
              </ToggleGroupItem>
              <ToggleGroupItem className="appearance-theme-option" value="light">
                <Sun className="appearance-theme-icon" aria-hidden="true" />
                浅色
              </ToggleGroupItem>
              <ToggleGroupItem className="appearance-theme-option" value="dark">
                <Moon className="appearance-theme-icon" aria-hidden="true" />
                深色
              </ToggleGroupItem>
            </ToggleGroup>
            {errors.theme && (
              <p
                id="appearance-theme-error"
                className="appearance-theme-error max-w-60 text-xs text-destructive"
                role="alert"
              >
                {errors.theme}
              </p>
            )}
          </div>
        </div>
      </Card>

      <Tabs
        className="appearance-mode-tabs flex flex-col gap-4"
        value={editMode}
        onValueChange={(value) => {
          if (value === 'light' || value === 'dark') setEditMode(value)
        }}
      >
        <div className="appearance-mode-tabs-bar flex flex-wrap items-center justify-between gap-2">
          <TabsList className="appearance-mode-tabs-list">
            <TabsTrigger value="light" className="appearance-mode-tab gap-1.5 px-3">
              {activeMode === 'light' && (
                <span
                  className="appearance-mode-active-dot size-1.5 rounded-full bg-emerald-500"
                  aria-hidden="true"
                />
              )}
              浅色外观
            </TabsTrigger>
            <TabsTrigger value="dark" className="appearance-mode-tab gap-1.5 px-3">
              {activeMode === 'dark' && (
                <span
                  className="appearance-mode-active-dot size-1.5 rounded-full bg-emerald-500"
                  aria-hidden="true"
                />
              )}
              深色外观
            </TabsTrigger>
          </TabsList>
          {editMode !== activeMode && (
            <Badge variant="secondary" className="appearance-tab-inactive-badge">
              {editMode === 'dark' ? '切换至深色模式后生效' : '切换至浅色模式后生效'}
            </Badge>
          )}
        </div>
        <TabsContent value="light" className="appearance-mode-tab-content">
          {renderModePanel('light')}
        </TabsContent>
        <TabsContent value="dark" className="appearance-mode-tab-content">
          {renderModePanel('dark')}
        </TabsContent>
      </Tabs>
    </section>
  )
}
