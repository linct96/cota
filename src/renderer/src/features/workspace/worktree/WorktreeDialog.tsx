import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, CircleAlert, Copy, ShieldAlert, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { useGitBranches } from '@/state/git-branches-store'
import { z } from 'zod'
import type { WorktreeSetupRule } from '../../../../../shared/worktree-setup'
import { revalidateLogic, useForm, useSelector } from '@tanstack/react-form'
import { worktreeFormSchema } from '@/features/workspace/worktree/schemas'
import { ResultError, unwrap } from '../../../../../shared/contracts'
import type { WorktreePlan } from '../../../../../shared/contracts'
import { worktreeBranchSegment } from '../../../../../shared/worktree-names'
import { useWorkspace } from '@/state/workspace'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { parseWorktreeErrorMessage } from '@/lib/worktree-error'
import { abbreviateHomePath } from '@/lib/utils'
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

function partialCreationError(error: Error) {
  if (
    error instanceof ResultError &&
    (error.code === 'CONFIG_PERSIST_FAILED' ||
      error.details?.gitState === 'created' ||
      error.details?.gitState === 'unknown')
  )
    return error
}

export function WorktreeDialog({ projectPath, close }: { projectPath: string; close: () => void }) {
  const [open, setOpen] = useState(true)
  const [setupRules, setSetupRules] = useState<WorktreeSetupRule[]>()
  const [setupError, setSetupError] = useState<string>()
  const [setupAttempt, setSetupAttempt] = useState(0)
  const [branchPrefix, setBranchPrefix] = useState('')
  const [suggestionAttempt, setSuggestionAttempt] = useState(0)
  const [suggestionError, setSuggestionError] = useState<string>()
  const target = useMemo(() => ({ projectPath }), [projectPath])
  const resource = useGitBranches(target, true)
  const branches =
    resource.references?.branches
      .filter((branch) => branch.ref.startsWith('refs/heads/'))
      .map((branch) => branch.label) || []
  const currentBranch = resource.currentBranch
  const { error: repositoryError, refresh: refreshBranches } = resource
  const [operationError, setOperationError] = useState<{
    stage: 'plan' | 'create'
    error: Error
  }>()
  const [plan, setPlan] = useState<WorktreePlan>()
  const [planAttempt, setPlanAttempt] = useState(0)
  const [rechecking, setRechecking] = useState(false)
  const [scanMessage, setScanMessage] = useState<string>()
  const [copiedDiag, setCopiedDiag] = useState(false)
  const criticalError =
    operationError?.stage === 'create' ? partialCreationError(operationError.error) : undefined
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
        criticalError
      )
        return
      submitting.current = true
      setOperationError(undefined)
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
          toast.error('工作树已创建，但无法启动初始化', {
            description: result.setupError,
            duration: 10000,
          })
        }
        setOpen(false)
      } catch (failure) {
        reportFailure(failure, 'create')
      } finally {
        submitting.current = false
      }
    },
  })
  const reportFailure = useCallback(
    (failure: unknown, stage: 'plan' | 'create') => {
      const error = failure instanceof Error ? failure : new Error(String(failure))
      setPlan(undefined)
      if (error instanceof ResultError && !partialCreationError(error)) {
        const field =
          error.code === 'BASE_REF_NOT_FOUND'
            ? 'baseRef'
            : error.code === 'BRANCH_EXISTS' || error.code === 'INVALID_BRANCH_NAME'
              ? 'name'
              : undefined
        if (field) {
          form.setFieldMeta(field, (meta) => ({
            ...meta,
            isTouched: true,
            errorMap: { ...meta.errorMap, onServer: { message: error.message } },
          }))
          setOperationError(undefined)
          if (field === 'baseRef') refreshBranches()
          return
        }
      }
      setOperationError({ stage, error })
    },
    [form, refreshBranches],
  )

  useEffect(() => {
    let disposed = false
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
  }, [projectPath, setupAttempt])
  useEffect(() => {
    if (resource.references && !baseEdited.current && !form.state.values.baseRef)
      form.setFieldValue('baseRef', currentBranch || 'HEAD')
  }, [resource.references, currentBranch, form])
  const name = useSelector(form.store, (state) => state.values.name)
  const baseRef = useSelector(form.store, (state) => state.values.baseRef)
  const setupRuleId = useSelector(form.store, (state) => state.values.setupRuleId)
  const selectedRule =
    setupRuleId && setupRuleId !== NO_SETUP_RULE
      ? setupRules?.find((rule) => rule.id === setupRuleId)
      : undefined
  const pending = useSelector(form.store, (state) => state.isSubmitting) || rechecking
  const fieldsDisabled = pending || !!criticalError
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
        setSuggestionError(undefined)
      })
      .catch((failure) => {
        if (!disposed) setSuggestionError(failure.message)
      })
    return () => {
      disposed = true
    }
  }, [projectPath, suggestionAttempt, form])
  const canPlan = !!branchName && worktreeFormSchema.safeParse({ name, baseRef }).success
  useEffect(() => {
    if (!open || criticalError || !canPlan) return
    let disposed = false
    const isCurrent = () =>
      !disposed && form.state.values.name === name && form.state.values.baseRef === baseRef
    const timer = window.setTimeout(() => {
      void window.desktop
        .planGitWorktree({ projectPath, name, branchName, baseRef })
        .then(unwrap)
        .then((value) => {
          if (!isCurrent()) return
          for (const field of ['name', 'baseRef'] as const) {
            form.setFieldMeta(field, (meta) => ({
              ...meta,
              errorMap: { ...meta.errorMap, onServer: undefined },
            }))
          }
          setPlan(value)
          setOperationError(undefined)
        })
        .catch((failure) => {
          if (isCurrent()) reportFailure(failure, 'plan')
        })
    }, 300)
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [
    open,
    criticalError,
    canPlan,
    projectPath,
    name,
    branchName,
    baseRef,
    planAttempt,
    form,
    reportFailure,
  ])
  const validPlan =
    plan && plan.name === name.trim() && plan.branchName === branchName && plan.baseRef === baseRef
  const alertMessage =
    criticalError?.message || repositoryError || suggestionError || operationError?.error.message
  const parsedAlert = alertMessage
    ? parseWorktreeErrorMessage(alertMessage, {
        path:
          criticalError?.details?.path ||
          (operationError?.error instanceof ResultError
            ? operationError.error.details?.path
            : undefined),
        operationId:
          criticalError?.details?.operationId ||
          (operationError?.error instanceof ResultError
            ? operationError.error.details?.operationId
            : undefined),
      })
    : undefined
  const alertVariant =
    !criticalError && !repositoryError && !!suggestionError ? 'warning' : 'destructive'
  const alertTitle = criticalError
    ? criticalError.code === 'CONFIG_PERSIST_FAILED'
      ? '工作树已创建，但登记保存失败'
      : '工作树创建状态需确认'
    : repositoryError
      ? '无法读取仓库分支'
      : suggestionError
        ? '无法获取工作树名称'
        : operationError?.stage === 'plan'
          ? '无法检查工作树'
          : '无法创建工作树'

  useEffect(() => {
    if (!copiedDiag) return
    const timer = window.setTimeout(() => setCopiedDiag(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedDiag])

  function copyAlertDiagnostic() {
    if (!alertMessage) return
    void window.desktop
      .writeClipboard(alertMessage)
      .then(unwrap)
      .then(() => setCopiedDiag(true))
      .catch(console.error)
  }

  function retryCheck() {
    if (repositoryError || !baseRef || form.getFieldMeta('baseRef')?.errorMap.onServer)
      refreshBranches()
    if (suggestionError) {
      setSuggestionError(undefined)
      setSuggestionAttempt((attempt) => attempt + 1)
    }
    if (canPlan) {
      setPlan(undefined)
      setOperationError(undefined)
      setPlanAttempt((attempt) => attempt + 1)
    }
  }

  async function recheckWorktree() {
    if (!criticalError || rechecking) return
    setRechecking(true)
    setScanMessage(undefined)
    try {
      const scan = await useWorkspace.getState().refreshWorktrees(projectPath)
      if (!scan) {
        setScanMessage('未取得本次重检结果，请重试。')
        return
      }
      if (scan.repository.status !== 'ready') throw new Error(scan.repository.error)
      if (scan.error) throw new Error(scan.error)
      const path = criticalError.details?.path
      const entry = scan.entries.find(({ record }) => record.path === path)
      const external = scan.external.find((worktree) => worktree.path === path)
      setScanMessage(
        entry
          ? entry.error || '已找到 Cota 中的工作树登记。'
          : external && !external.prunable
            ? 'Git 中已存在此工作树，Cota 尚未登记。请勿重复创建。'
            : '未确认工作树可用，请先检查目标目录和 Git 分支，再决定是否重新创建。',
      )
    } catch (failure) {
      setScanMessage(`重检失败：${failure instanceof Error ? failure.message : String(failure)}`)
    } finally {
      setRechecking(false)
    }
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (submitting.current || rechecking) details.cancel()
        else setOpen(next)
      }}
      onOpenChangeComplete={(next) => {
        if (!next) close()
      }}
    >
      <DialogContent
        className="worktree-create-dialog max-h-[85vh] overflow-y-auto"
        showCloseButton={false}
      >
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
                    data-disabled={fieldsDisabled}
                  >
                    <div className="worktree-name-label-row flex items-center justify-between gap-2">
                      <FieldLabel className="worktree-name-label" htmlFor="worktree-name">
                        工作区名称
                      </FieldLabel>
                      {!!field.state.meta.errorMap.onServer && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="worktree-name-recheck"
                          disabled={fieldsDisabled || !canPlan}
                          aria-label="重检工作区名称"
                          onClick={retryCheck}
                        >
                          重检
                        </Button>
                      )}
                    </div>
                    <Input
                      className="worktree-name-input"
                      id="worktree-name"
                      name={field.name}
                      value={field.state.value}
                      maxLength={1024}
                      required
                      disabled={fieldsDisabled}
                      onBlur={field.handleBlur}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? 'worktree-name-error' : undefined}
                      onChange={(event) => {
                        nameEdited.current = true
                        field.handleChange(event.target.value)
                        field.setMeta((meta) => ({
                          ...meta,
                          errorMap: { ...meta.errorMap, onServer: undefined },
                        }))
                        setPlan(undefined)
                        setOperationError(undefined)
                      }}
                    />
                    {invalid && (
                      <FieldError
                        id="worktree-name-error"
                        className="worktree-name-error wrap-anywhere"
                        errors={field.state.meta.errors}
                      />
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
                    data-disabled={fieldsDisabled || !baseRef}
                  >
                    <div className="worktree-base-label-row flex items-center justify-between gap-2">
                      <FieldLabel className="worktree-base-label" htmlFor="worktree-base">
                        基础引用
                      </FieldLabel>
                      {!!field.state.meta.errorMap.onServer && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="worktree-base-recheck"
                          disabled={fieldsDisabled || !canPlan}
                          aria-label="重检基础引用"
                          onClick={retryCheck}
                        >
                          重检
                        </Button>
                      )}
                    </div>
                    <Select
                      name={field.name}
                      value={field.state.value || null}
                      disabled={fieldsDisabled || !baseRef}
                      onValueChange={(value) => {
                        if (!value) return
                        if (value === field.state.value) {
                          if (field.state.meta.errorMap.onServer && canPlan) retryCheck()
                          return
                        }
                        baseEdited.current = true
                        field.handleChange(value)
                        field.setMeta((meta) => ({
                          ...meta,
                          errorMap: { ...meta.errorMap, onServer: undefined },
                        }))
                        setPlan(undefined)
                        setOperationError(undefined)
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
                      <FieldError
                        id="worktree-base-error"
                        className="worktree-base-error wrap-anywhere"
                        errors={field.state.meta.errors}
                      />
                    )}
                  </Field>
                )
              }}
            </form.Field>
            <form.Field name="setupRuleId">
              {(field) => (
                <Field
                  className="worktree-setup-rule-field"
                  data-invalid={!!setupError}
                  data-disabled={fieldsDisabled || !setupRules?.length}
                >
                  <div className="worktree-setup-rule-label-row flex items-center justify-between gap-2">
                    <FieldLabel className="worktree-setup-rule-label" htmlFor="worktree-setup-rule">
                      初始化规则（可选）
                    </FieldLabel>
                    {setupError && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="worktree-setup-rule-retry"
                        disabled={fieldsDisabled}
                        aria-label="重试读取初始化规则"
                        onClick={() => {
                          setSetupError(undefined)
                          setSetupAttempt((attempt) => attempt + 1)
                        }}
                      >
                        重试
                      </Button>
                    )}
                  </div>
                  <Select
                    name={field.name}
                    value={setupRules?.length ? field.state.value : null}
                    disabled={fieldsDisabled || !setupRules?.length}
                    onValueChange={(value) => {
                      if (value !== null) field.handleChange(value)
                    }}
                  >
                    <SelectTrigger
                      className="worktree-setup-rule-select w-full"
                      id="worktree-setup-rule"
                      onBlur={field.handleBlur}
                      aria-invalid={!!setupError}
                      aria-describedby={setupError ? 'worktree-setup-read-error' : undefined}
                    >
                      <SelectValue className="worktree-setup-rule-value">
                        {(value) => {
                          if (setupError) return '读取失败'
                          if (!setupRules) return '正在读取…'
                          return setupRules.find((rule) => rule.id === value)?.name || '不初始化'
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent className="worktree-setup-rule-options">
                      <SelectGroup className="worktree-setup-rule-group">
                        <SelectItem className="worktree-setup-rule-option" value={NO_SETUP_RULE}>
                          不初始化
                        </SelectItem>
                        {setupRules?.map((rule) => (
                          <SelectItem
                            className="worktree-setup-rule-option"
                            key={rule.id}
                            value={rule.id}
                          >
                            {rule.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  {setupError && (
                    <FieldError
                      id="worktree-setup-read-error"
                      className="worktree-setup-read-error wrap-anywhere"
                    >
                      暂时无法读取初始化规则：{setupError}
                    </FieldError>
                  )}
                </Field>
              )}
            </form.Field>
          </FieldGroup>
          {parsedAlert && (
            <div className="worktree-create-error-group flex min-w-0 flex-col gap-2">
              <Alert
                className="worktree-create-error"
                variant={alertVariant}
                data-critical={criticalError ? 'true' : undefined}
              >
                {criticalError ? (
                  <ShieldAlert className="worktree-create-error-icon" aria-hidden="true" />
                ) : alertVariant === 'warning' ? (
                  <TriangleAlert className="worktree-create-error-icon" aria-hidden="true" />
                ) : (
                  <CircleAlert className="worktree-create-error-icon" aria-hidden="true" />
                )}
                <AlertTitle className="worktree-create-error-title">{alertTitle}</AlertTitle>
                <AlertDescription className="worktree-create-error-message wrap-anywhere whitespace-pre-line">
                  {parsedAlert.summary}
                  {scanMessage && (
                    <output className="worktree-recheck-result mt-1.5 block font-medium text-foreground">
                      {scanMessage}
                    </output>
                  )}
                </AlertDescription>
                <AlertAction className="worktree-create-error-action">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="worktree-replan-button"
                    disabled={
                      pending ||
                      (!criticalError && !repositoryError && !suggestionError && !canPlan)
                    }
                    onClick={criticalError ? () => void recheckWorktree() : retryCheck}
                  >
                    {rechecking
                      ? '重检中…'
                      : !criticalError && (repositoryError || suggestionError)
                        ? '重试'
                        : '重检'}
                  </Button>
                </AlertAction>
              </Alert>
              {(parsedAlert.path || parsedAlert.operationId) && (
                <div className="worktree-error-meta flex items-start justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[0.6875rem]">
                  <div className="worktree-error-meta-lines flex min-w-0 flex-1 flex-col gap-0.5 font-mono [unicode-bidi:plaintext]">
                    {parsedAlert.path && (
                      <span className="worktree-error-path wrap-anywhere">
                        目录：{abbreviateHomePath(parsedAlert.path)}
                      </span>
                    )}
                    {parsedAlert.operationId && (
                      <span className="worktree-error-operation-id truncate">
                        操作：{parsedAlert.operationId}
                      </span>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="worktree-error-copy shrink-0"
                    onClick={copyAlertDiagnostic}
                  >
                    {copiedDiag ? (
                      <>
                        <Check className="worktree-error-copy-icon" aria-hidden="true" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="worktree-error-copy-icon" aria-hidden="true" />
                        复制诊断
                      </>
                    )}
                  </Button>
                </div>
              )}
            </div>
          )}
          <DialogFooter className="worktree-create-footer">
            <Button
              className="worktree-create-cancel"
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              {criticalError ? '关闭' : '取消'}
            </Button>
            <Button
              className="worktree-create-submit"
              type="submit"
              disabled={fieldsDisabled || !validPlan || !!repositoryError}
            >
              {selectedRule ? '创建并初始化' : '创建'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
