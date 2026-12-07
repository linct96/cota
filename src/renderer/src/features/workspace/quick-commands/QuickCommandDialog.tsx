import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { revalidateLogic, useForm, useSelector } from '@tanstack/react-form'
import { Folder, Globe } from 'lucide-react'
import type { QuickCommand } from '../../../../../shared/contracts'
import {
  GLOBAL_SCOPE_VALUE,
  decodeQuickCommandScope,
  encodeQuickCommandScope,
  quickCommandFormSchema,
} from '@/features/workspace/quick-commands/schemas'
import { abbreviateHomePath, folderName } from '@/lib/utils'
import { useWorkspace } from '@/state/workspace'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

export function QuickCommandDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  command,
  projectPath,
  initialScope,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenChangeComplete: (open: boolean) => void
  command?: QuickCommand
  projectPath?: string
  initialScope?: QuickCommand['scope']['type']
}) {
  const id = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const saving = useRef(false)
  const [error, setError] = useState<string>()
  const projects = useWorkspace((state) => state.projects)
  const projectItems = useMemo(() => {
    const paths =
      command?.scope.type === 'project' && !projects.includes(command.scope.projectPath)
        ? [command.scope.projectPath, ...projects]
        : projects
    const names = paths.map(folderName)
    const counts = new Map<string, number>()
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
    return paths.map((path, index) => {
      const name = names[index]
      return {
        value: encodeQuickCommandScope({ type: 'project', projectPath: path }),
        path,
        label: counts.get(name) === 1 ? name : `${name} — ${abbreviateHomePath(path)}`,
      }
    })
  }, [command, projects])
  const scopeItems = useMemo(
    () => [
      { value: GLOBAL_SCOPE_VALUE, label: '全局' },
      ...projectItems.map(({ value, label }) => ({ value, label })),
    ],
    [projectItems],
  )
  const projectItemByValue = useMemo(
    () => new Map(projectItems.map((item) => [item.value, item])),
    [projectItems],
  )
  const defaultProjectPath =
    projectPath && projects.includes(projectPath) ? projectPath : projects[0] || ''
  const defaultScope: QuickCommand['scope'] = command
    ? command.scope
    : initialScope === 'global'
      ? { type: 'global' }
      : defaultProjectPath
        ? { type: 'project', projectPath: defaultProjectPath }
        : { type: 'global' }
  const commandId = command?.id
  const initialValues = {
    name: command?.name || '',
    command: command?.command || '',
    scope: encodeQuickCommandScope(defaultScope),
  }
  // Keep the defaults stable for this draft, even when projects refresh in the background.
  const [session, setSession] = useState({ open, commandId, initialValues })
  if (open !== session.open || (open && commandId !== session.commandId)) {
    setSession({ open, commandId, initialValues: open ? initialValues : session.initialValues })
    if (open) setError(undefined)
  }

  function focusFirstInvalid() {
    requestAnimationFrame(() => {
      const node = formRef.current
      if (!node?.closest('[data-slot="dialog-content"][data-open]')) return
      const first = node.querySelector<HTMLElement>(
        ':is(input, textarea, button, [tabindex])[aria-invalid="true"]:not(:disabled):not([aria-disabled="true"])',
      )
      first?.focus({ preventScroll: true })
      first?.scrollIntoView({ block: 'nearest' })
    })
  }

  const form = useForm({
    defaultValues: session.initialValues,
    validationLogic: revalidateLogic({ mode: 'blur', modeAfterSubmission: 'change' }),
    validators: { onDynamic: quickCommandFormSchema },
    onSubmitInvalid: focusFirstInvalid,
    onSubmit: async ({ value }) => {
      if (!open || saving.current) return
      saving.current = true
      setError(undefined)
      try {
        const state = useWorkspace.getState()
        if (command && !state.preferences.quickCommands.some((entry) => entry.id === command.id))
          throw new Error('该命令已被删除，请关闭弹窗后重试。')
        const scope = decodeQuickCommandScope(value.scope)
        if (!scope) throw new Error('请选择作用域。')
        const next: QuickCommand = {
          id: command?.id || crypto.randomUUID(),
          name: value.name.trim(),
          command: value.command.replace(/\r\n?/g, '\n'),
          scope,
        }
        await state.savePreferences({
          ...state.preferences,
          quickCommands: command
            ? state.preferences.quickCommands.map((entry) => (entry.id === next.id ? next : entry))
            : [...state.preferences.quickCommands, next],
        })
        onOpenChange(false)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        saving.current = false
      }
    },
  })
  const submitting = useSelector(form.store, (state) => state.isSubmitting)
  const dirty = useSelector(form.store, (state) => !state.isDefaultValue)
  useLayoutEffect(() => {
    form.reset(session.initialValues)
  }, [form, session.initialValues])

  return (
    <Dialog
      open={open}
      disablePointerDismissal={dirty || submitting}
      onOpenChange={(next, details) => {
        if (form.state.isSubmitting) details.cancel()
        else onOpenChange(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next && !open) setError(undefined)
        onOpenChangeComplete(next)
      }}
    >
      <DialogContent
        ref={dialogRef}
        initialFocus={command ? undefined : dialogRef}
        className="quick-command-dialog max-h-[calc(100%-2rem)] overflow-y-auto"
        showCloseButton={false}
      >
        <DialogHeader className="quick-command-dialog-header">
          <DialogTitle className="quick-command-dialog-title">
            {command ? '编辑快捷命令' : '新增快捷命令'}
          </DialogTitle>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          className="quick-command-form flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (form.state.isSubmitting) return
            // Refresh stale blur errors before TanStack Form checks whether it can submit.
            if (!form.state.isValid) form.validateSync('submit')
            void form.handleSubmit()
          }}
        >
          <FieldGroup className="quick-command-fields">
            <form.Field name="name">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                return (
                  <Field
                    className="quick-command-name-field"
                    data-invalid={invalid}
                    data-disabled={submitting}
                  >
                    <FieldLabel className="quick-command-name-label" htmlFor={`${id}-name`}>
                      名称
                    </FieldLabel>
                    <Input
                      id={`${id}-name`}
                      name={field.name}
                      className="quick-command-name-input"
                      value={field.state.value}
                      maxLength={80}
                      autoComplete="off"
                      disabled={submitting}
                      required
                      placeholder="例如：运行测试"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? `${id}-name-error` : undefined}
                    />
                    {invalid && (
                      <FieldError
                        className="quick-command-name-error"
                        id={`${id}-name-error`}
                        errors={field.state.meta.errors}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="command">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                return (
                  <Field
                    className="quick-command-command-field"
                    data-invalid={invalid}
                    data-disabled={submitting}
                  >
                    <FieldLabel className="quick-command-command-label" htmlFor={`${id}-command`}>
                      Shell 命令
                    </FieldLabel>
                    <Textarea
                      id={`${id}-command`}
                      name={field.name}
                      className="quick-command-command-input font-mono"
                      value={field.state.value}
                      maxLength={8192}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      disabled={submitting}
                      required
                      placeholder="pnpm dev"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? `${id}-command-error` : undefined}
                    />
                    {invalid && (
                      <FieldError
                        className="quick-command-command-error"
                        id={`${id}-command-error`}
                        errors={field.state.meta.errors}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="scope">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                const selectedProject = projectItemByValue.get(field.state.value)
                const isGlobal = field.state.value === GLOBAL_SCOPE_VALUE
                return (
                  <Field
                    className="quick-command-scope-field"
                    data-invalid={invalid}
                    data-disabled={submitting}
                  >
                    <FieldLabel className="quick-command-scope-label" htmlFor={`${id}-scope`}>
                      作用域
                    </FieldLabel>
                    <Select
                      name={field.name}
                      items={scopeItems}
                      value={field.state.value}
                      disabled={submitting}
                      onValueChange={(value) => {
                        if (value) field.handleChange(value)
                      }}
                    >
                      <SelectTrigger
                        className="quick-command-scope-select w-full"
                        id={`${id}-scope`}
                        onBlur={field.handleBlur}
                        aria-invalid={invalid}
                        aria-describedby={invalid ? `${id}-scope-error` : undefined}
                      >
                        <SelectValue
                          className="quick-command-scope-value min-w-0 flex-1"
                          placeholder="选择作用域"
                        >
                          {isGlobal ? (
                            <span className="quick-command-scope-value-content flex min-w-0 flex-1 items-center gap-2">
                              <Globe className="quick-command-scope-icon text-app-muted-foreground" />
                              <span className="quick-command-scope-name min-w-0 truncate">
                                全局
                              </span>
                            </span>
                          ) : selectedProject ? (
                            <span className="quick-command-scope-value-content flex min-w-0 flex-1 items-center gap-2">
                              <Folder className="quick-command-scope-icon text-app-muted-foreground" />
                              <span
                                className="quick-command-scope-name min-w-0 truncate [unicode-bidi:plaintext]"
                                title={selectedProject.path}
                              >
                                {selectedProject.label}
                              </span>
                            </span>
                          ) : null}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent className="quick-command-scope-options w-(--anchor-width)">
                        <SelectGroup className="quick-command-scope-global-group">
                          <SelectItem
                            className="quick-command-scope-global-option"
                            value={GLOBAL_SCOPE_VALUE}
                          >
                            <span className="quick-command-scope-option-content flex min-w-0 items-center gap-2">
                              <Globe className="quick-command-scope-icon text-app-muted-foreground" />
                              <span className="quick-command-scope-option-label min-w-0 truncate">
                                全局
                              </span>
                            </span>
                          </SelectItem>
                        </SelectGroup>
                        {projectItems.length > 0 && (
                          <>
                            <SelectSeparator className="quick-command-scope-separator my-0" />
                            <SelectGroup className="quick-command-scope-project-group">
                              <SelectLabel className="quick-command-scope-group-label py-1 text-2xs font-medium">
                                项目
                              </SelectLabel>
                              {projectItems.map(({ value, path, label }) => (
                                <SelectItem
                                  className="quick-command-scope-project-option"
                                  key={value}
                                  value={value}
                                  title={path}
                                >
                                  <span className="quick-command-scope-option-content flex min-w-0 items-center gap-2">
                                    <Folder className="quick-command-scope-icon text-app-muted-foreground" />
                                    <span className="quick-command-scope-option-label min-w-0 truncate [unicode-bidi:plaintext]">
                                      {label}
                                    </span>
                                  </span>
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </>
                        )}
                      </SelectContent>
                    </Select>
                    {invalid && (
                      <FieldError
                        className="quick-command-scope-error"
                        id={`${id}-scope-error`}
                        errors={field.state.meta.errors}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>
          </FieldGroup>
          {error && (
            <Alert className="quick-command-save-error" variant="destructive">
              <AlertDescription className="quick-command-save-error-message">
                {error}
              </AlertDescription>
            </Alert>
          )}
          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(formSubmitting) => (
              <DialogFooter className="quick-command-dialog-footer">
                <Button
                  type="button"
                  variant="outline"
                  className="quick-command-cancel"
                  disabled={formSubmitting}
                  onMouseDown={(event) => {
                    // Keep blur validation from moving the button before the click lands.
                    if (event.button === 0) event.preventDefault()
                  }}
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
                <Button type="submit" className="quick-command-save" disabled={formSubmitting}>
                  {formSubmitting ? '保存中…' : command ? '保存' : '创建'}
                </Button>
              </DialogFooter>
            )}
          </form.Subscribe>
        </form>
      </DialogContent>
    </Dialog>
  )
}
