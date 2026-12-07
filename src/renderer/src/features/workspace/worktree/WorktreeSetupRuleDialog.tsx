import { useEffect, useId, useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { revalidateLogic, useForm, useSelector } from '@tanstack/react-form'
import { unwrap } from '../../../../../shared/contracts'
import { setupFileLines, worktreeSetupRuleSchema } from '../../../../../shared/worktree-setup'
import type { WorktreeSetupRule } from '../../../../../shared/worktree-setup'
import { worktreeSetupFormSchema } from '@/features/workspace/worktree/schemas'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Textarea } from '@/components/ui/textarea'

export function WorktreeSetupRuleDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  projectPath,
  rules,
  rule,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenChangeComplete: (open: boolean) => void
  projectPath: string
  rules: WorktreeSetupRule[]
  rule?: WorktreeSetupRule
  onSaved: (nextRules: WorktreeSetupRule[]) => void
}) {
  const id = useId()
  const saving = useRef(false)
  const [error, setError] = useState<string>()

  const form = useForm({
    defaultValues: {
      name: rule?.name || '',
      copyFiles: rule?.copyFiles.join('\n') || '',
      command: rule?.command || '',
    },
    validationLogic: revalidateLogic({ mode: 'change' }),
    validators: { onDynamic: worktreeSetupFormSchema },
    onSubmit: async ({ value }) => {
      if (!open || saving.current) return
      saving.current = true
      setError(undefined)
      try {
        const nextRule = worktreeSetupRuleSchema.parse({
          id: rule?.id || crypto.randomUUID(),
          name: value.name.trim(),
          copyFiles: setupFileLines(value.copyFiles),
          command: value.command.trim(),
        })
        const nextRules = rule
          ? rules.map((entry) => (entry.id === nextRule.id ? nextRule : entry))
          : [...rules, nextRule]
        unwrap(await window.desktop.saveWorktreeSetupConfig(projectPath, nextRules))
        onSaved(nextRules)
        onOpenChange(false)
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
      } finally {
        saving.current = false
      }
    },
  })

  const submitting = useSelector(form.store, (state) => state.isSubmitting)

  useEffect(() => {
    if (!open) return
    form.reset({
      name: rule?.name || '',
      copyFiles: rule?.copyFiles.join('\n') || '',
      command: rule?.command || '',
    })
  }, [open, rule, form])

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (saving.current) details.cancel()
        else onOpenChange(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next && !open) setError(undefined)
        onOpenChangeComplete(next)
      }}
    >
      <DialogContent
        className="worktree-setup-rule-dialog max-h-[85vh] overflow-y-auto"
        showCloseButton={false}
      >
        <DialogHeader className="worktree-setup-rule-header">
          <DialogTitle className="worktree-setup-rule-title">
            {rule ? '编辑初始化规则' : '新增初始化规则'}
          </DialogTitle>
        </DialogHeader>
        <form
          className="worktree-setup-rule-form flex flex-col gap-4"
          noValidate
          aria-busy={submitting}
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            void form.handleSubmit()
          }}
        >
          <FieldGroup className="worktree-setup-rule-fields">
            <form.Field name="name">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                return (
                  <Field
                    className="worktree-setup-rule-name-field"
                    data-invalid={invalid}
                    data-disabled={submitting}
                  >
                    <FieldLabel className="worktree-setup-rule-name-label" htmlFor={`${id}-name`}>
                      名称
                    </FieldLabel>
                    <Input
                      id={`${id}-name`}
                      name={field.name}
                      className="worktree-setup-rule-name-input"
                      value={field.state.value}
                      maxLength={80}
                      autoComplete="off"
                      disabled={submitting}
                      required
                      placeholder="例如：标准开发环境"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? `${id}-name-error` : undefined}
                    />
                    {invalid && (
                      <FieldError
                        className="worktree-setup-rule-name-error"
                        id={`${id}-name-error`}
                        errors={field.state.meta.errors}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="copyFiles">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                return (
                  <Field
                    className="worktree-setup-rule-files-field"
                    data-invalid={invalid}
                    data-disabled={submitting}
                  >
                    <FieldLabel className="worktree-setup-rule-files-label" htmlFor={`${id}-files`}>
                      复制本地文件
                    </FieldLabel>
                    <Textarea
                      id={`${id}-files`}
                      name={field.name}
                      className="worktree-setup-rule-files-input font-mono"
                      value={field.state.value}
                      disabled={submitting}
                      rows={3}
                      maxLength={110000}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      placeholder={'.env.local\nconfig/local.json'}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? `${id}-files-error` : undefined}
                    />
                    {invalid && (
                      <FieldError
                        className="worktree-setup-rule-files-error"
                        id={`${id}-files-error`}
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
                    className="worktree-setup-rule-command-field"
                    data-invalid={invalid}
                    data-disabled={submitting}
                  >
                    <FieldLabel
                      className="worktree-setup-rule-command-label"
                      htmlFor={`${id}-command`}
                    >
                      初始化命令
                    </FieldLabel>
                    <Textarea
                      id={`${id}-command`}
                      name={field.name}
                      className="worktree-setup-rule-command-input font-mono"
                      value={field.state.value}
                      disabled={submitting}
                      rows={4}
                      maxLength={16384}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      placeholder="pnpm install --frozen-lockfile"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? `${id}-command-error` : undefined}
                    />
                    {invalid && (
                      <FieldError
                        className="worktree-setup-rule-command-error"
                        id={`${id}-command-error`}
                        errors={field.state.meta.errors}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>
          </FieldGroup>
          {error && (
            <Alert className="worktree-setup-rule-save-error" variant="destructive">
              <CircleAlert className="worktree-setup-rule-save-error-icon" aria-hidden="true" />
              <AlertTitle className="worktree-setup-rule-save-error-title">
                无法保存初始化规则
              </AlertTitle>
              <AlertDescription className="worktree-setup-rule-save-error-message wrap-anywhere">
                {error}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter className="worktree-setup-rule-footer">
            <Button
              type="button"
              variant="outline"
              className="worktree-setup-rule-cancel"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button type="submit" className="worktree-setup-rule-save" disabled={submitting}>
              {submitting ? '保存中…' : rule ? '保存' : '创建'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
