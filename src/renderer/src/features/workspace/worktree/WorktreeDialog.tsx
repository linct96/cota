import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useGitBranches } from '@/state/git-branches-store'
import { z } from 'zod'
import type { WorktreeSetupRule } from '../../../../../shared/worktree-setup'
import { revalidateLogic, useForm, useStore } from '@tanstack/react-form'
import { worktreeFormSchema } from '@/features/workspace/worktree/schemas'
import { unwrap } from '../../../../../shared/contracts'
import type { WorktreePlan } from '../../../../../shared/contracts'
import { worktreeBranchSegment } from '../../../../../shared/worktree-names'
import { useWorkspace } from '@/state/workspace'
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
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const NO_SETUP_RULE = ':none'

export function WorktreeDialog({ projectPath, close }: { projectPath: string; close: () => void }) {
  const [open, setOpen] = useState(true)
  const [setupRules, setSetupRules] = useState<WorktreeSetupRule[]>()
  const [setupError, setSetupError] = useState<string>()
  const [branchPrefix, setBranchPrefix] = useState('')
  const [suggestionAttempt, setSuggestionAttempt] = useState(0)
  const target = useMemo(() => ({ projectPath }), [projectPath])
  const resource = useGitBranches(target, true)
  const branches =
    resource.references?.branches
      .filter((branch) => branch.ref.startsWith('refs/heads/'))
      .map((branch) => branch.label) || []
  const currentBranch = resource.currentBranch
  const repositoryError = resource.error
  const [error, setError] = useState<string>()
  const [plan, setPlan] = useState<WorktreePlan>()
  const [checkingPlan, setCheckingPlan] = useState(false)
  const submitting = useRef(false)
  const nameEdited = useRef(false)
  const baseEdited = useRef(false)
  const form = useForm({
    defaultValues: { name: '', baseRef: '', setupRuleId: NO_SETUP_RULE },
    validationLogic: revalidateLogic({ mode: 'change' }),
    validators: { onDynamic: worktreeFormSchema.extend({ setupRuleId: z.string() }) },
    onSubmit: async ({ value }) => {
      const branchName = `${branchPrefix}/${worktreeBranchSegment(value.name)}`
      if (
        !open ||
        !plan ||
        plan.name !== value.name.trim() ||
        plan.branchName !== branchName ||
        plan.baseRef !== value.baseRef ||
        submitting.current ||
        repositoryError ||
        checkingPlan
      )
        return
      submitting.current = true
      setError(undefined)
      try {
        const result = await useWorkspace.getState().createGitWorktree({
          projectPath,
          name: value.name.trim(),
          branchName,
          baseRef: value.baseRef,
          planId: plan.id,
          setupRule:
            value.setupRuleId === NO_SETUP_RULE
              ? undefined
              : setupRules?.find((rule) => rule.id === value.setupRuleId),
        })
        if (result.setupError) {
          toast.error('工作树已创建，但无法启动初始化', { description: result.setupError })
        }
        setOpen(false)
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
        setPlan(undefined)
      } finally {
        submitting.current = false
      }
    },
  })
  useEffect(() => {
    let disposed = false
    form.reset({ name: '', baseRef: '', setupRuleId: NO_SETUP_RULE })
    void window.desktop
      .worktreeSetupConfig(projectPath)
      .then(unwrap)
      .then((value) => {
        if (!disposed) setSetupRules(value)
      })
      .catch((failure) => {
        if (!disposed) setSetupError(failure instanceof Error ? failure.message : String(failure))
      })
    return () => {
      disposed = true
    }
  }, [projectPath, form])
  useEffect(() => {
    if (resource.references && !baseEdited.current && !form.state.values.baseRef)
      form.setFieldValue('baseRef', currentBranch || 'HEAD')
  }, [resource.references, currentBranch, form])
  const name = useStore(form.store, (state) => state.values.name)
  const baseRef = useStore(form.store, (state) => state.values.baseRef)
  const setupRuleId = useStore(form.store, (state) => state.values.setupRuleId)
  const selectedRule =
    setupRuleId && setupRuleId !== NO_SETUP_RULE
      ? setupRules?.find((rule) => rule.id === setupRuleId)
      : undefined
  const pending = useStore(form.store, (state) => state.isSubmitting) || checkingPlan
  const branchSegment = worktreeBranchSegment(name)
  const branchName = branchPrefix && branchSegment ? `${branchPrefix}/${branchSegment}` : ''
  useEffect(() => {
    let disposed = false
    void window.desktop
      .suggestWorktreeName(projectPath)
      .then(unwrap)
      .then((suggested) => {
        if (disposed) return
        if (!nameEdited.current) form.setFieldValue('name', suggested.name)
        setBranchPrefix(suggested.branchPrefix)
        setError(undefined)
      })
      .catch((failure) => {
        if (!disposed) setError(failure.message)
      })
    return () => {
      disposed = true
    }
  }, [projectPath, suggestionAttempt, form])
  useEffect(() => {
    let disposed = false
    if (!branchName || !worktreeFormSchema.safeParse({ name, baseRef }).success) return
    const timer = window.setTimeout(() => {
      void window.desktop
        .planGitWorktree({ projectPath, name, branchName, baseRef })
        .then(unwrap)
        .then((value) => {
          if (!disposed) {
            setPlan(value)
            setError(undefined)
          }
        })
        .catch((failure) => {
          if (!disposed) setError(failure.message)
        })
    }, 300)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [projectPath, name, branchName, baseRef])
  const validPlan =
    plan && plan.name === name.trim() && plan.branchName === branchName && plan.baseRef === baseRef
  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (submitting.current) details.cancel()
        else setOpen(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) close()
      }}
    >
      <DialogContent className="worktree-create-dialog" showCloseButton={false}>
        <DialogHeader className="worktree-create-header">
          <DialogTitle className="worktree-create-title">新建工作树</DialogTitle>
        </DialogHeader>
        <form
          className="worktree-create-form flex flex-col gap-5"
          aria-busy={pending}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          <FieldGroup className="worktree-create-fields">
            <form.Field name="name">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                return (
                  <Field
                    className="worktree-name-field"
                    data-invalid={invalid}
                    data-disabled={pending}
                  >
                    <FieldLabel className="worktree-name-label" htmlFor="worktree-name">
                      工作区名称
                    </FieldLabel>
                    <Input
                      className="worktree-name-input"
                      id="worktree-name"
                      name={field.name}
                      value={field.state.value}
                      maxLength={1024}
                      required
                      disabled={pending}
                      onBlur={field.handleBlur}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? 'worktree-name-error' : undefined}
                      onChange={(event) => {
                        nameEdited.current = true
                        field.handleChange(event.target.value)
                        setPlan(undefined)
                        if (branchPrefix) setError(undefined)
                      }}
                    />
                    {invalid && (
                      <FieldError id="worktree-name-error" errors={field.state.meta.errors} />
                    )}
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="baseRef">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                return (
                  <Field
                    className="worktree-base-field"
                    data-invalid={invalid}
                    data-disabled={pending || !baseRef}
                  >
                    <FieldLabel className="worktree-base-label" htmlFor="worktree-base">
                      基础引用
                    </FieldLabel>
                    <Select
                      name={field.name}
                      value={field.state.value || null}
                      disabled={pending || !baseRef}
                      onValueChange={(value) => {
                        if (!value) return
                        baseEdited.current = true
                        field.handleChange(value)
                        setPlan(undefined)
                        if (branchPrefix) setError(undefined)
                      }}
                    >
                      <SelectTrigger
                        className="worktree-base-select w-full"
                        id="worktree-base"
                        onBlur={field.handleBlur}
                        aria-invalid={invalid}
                        aria-describedby={invalid ? 'worktree-base-error' : undefined}
                      >
                        <SelectValue className="worktree-base-value" placeholder="选择基准分支">
                          {(value) => (value === 'HEAD' ? 'HEAD（当前提交）' : value)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent className="worktree-base-options max-h-[min(9.25rem,var(--available-height))]">
                        <SelectGroup className="worktree-base-group">
                          {!currentBranch && (
                            <SelectItem className="worktree-base-option" value="HEAD">
                              HEAD（当前提交）
                            </SelectItem>
                          )}
                          {branches.map((branch) => (
                            <SelectItem
                              className="worktree-base-option"
                              key={branch}
                              value={branch}
                            >
                              {branch}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    {invalid && (
                      <FieldError id="worktree-base-error" errors={field.state.meta.errors} />
                    )}
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="setupRuleId">
              {(field) => (
                <Field className="worktree-setup-rule-field" data-disabled={pending}>
                  <FieldLabel className="worktree-setup-rule-label" htmlFor="worktree-setup-rule">
                    初始化规则（可选）
                  </FieldLabel>
                  <Select
                    name={field.name}
                    value={setupRules?.length ? field.state.value : null}
                    disabled={pending}
                    onValueChange={(value) => {
                      if (value !== null) field.handleChange(value)
                    }}
                  >
                    <SelectTrigger
                      className="worktree-setup-rule-select w-full"
                      id="worktree-setup-rule"
                      onBlur={field.handleBlur}
                    >
                      <SelectValue className="worktree-setup-rule-value">
                        {(value) => {
                          if (value === null) return '选择初始化规则'
                          if (value === NO_SETUP_RULE) return '不初始化'
                          return setupRules?.find((rule) => rule.id === value)?.name || '不初始化'
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent className="worktree-setup-rule-options">
                      <SelectGroup className="worktree-setup-rule-group">
                        {setupRules?.length ? (
                          <>
                            <SelectItem
                              className="worktree-setup-rule-option"
                              value={NO_SETUP_RULE}
                            >
                              不初始化
                            </SelectItem>
                            {setupRules.map((rule) => (
                              <SelectItem
                                className="worktree-setup-rule-option"
                                key={rule.id}
                                value={rule.id}
                              >
                                {rule.name}
                              </SelectItem>
                            ))}
                          </>
                        ) : (
                          <SelectItem className="worktree-setup-rule-empty" value="" disabled>
                            {!setupRules && !setupError ? '正在读取初始化规则…' : '无数据'}
                          </SelectItem>
                        )}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              )}
            </form.Field>
          </FieldGroup>
          {setupError && (
            <p className="worktree-initialize-unavailable text-sm text-muted-foreground">
              暂时无法读取初始化规则：{setupError}
            </p>
          )}
          {(repositoryError || error) && (
            <p className="worktree-create-error text-sm text-destructive break-words" role="alert">
              {repositoryError || error}
            </p>
          )}
          {(error || repositoryError) && !plan && (
            <Button
              type="button"
              variant="outline"
              className="worktree-replan-button"
              disabled={pending || (!!branchPrefix && !!baseRef && (!name || !branchName))}
              onClick={() => {
                if (!branchPrefix || !baseRef) {
                  resource.refresh()
                  setSuggestionAttempt((attempt) => attempt + 1)
                  return
                }
                resource.refresh()
                setCheckingPlan(true)
                void window.desktop
                  .planGitWorktree({ projectPath, name, branchName, baseRef })
                  .then(unwrap)
                  .then((value) => {
                    setPlan(value)
                    setError(undefined)
                  })
                  .catch((failure) => setError(failure.message))
                  .finally(() => setCheckingPlan(false))
              }}
            >
              {branchPrefix && baseRef ? '重新检查' : '重新读取工作树信息'}
            </Button>
          )}
          <DialogFooter className="worktree-create-footer">
            <Button
              className="worktree-create-cancel"
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button
              className="worktree-create-submit"
              type="submit"
              disabled={pending || !validPlan || !!repositoryError}
            >
              {selectedRule ? '创建并初始化' : '创建'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
