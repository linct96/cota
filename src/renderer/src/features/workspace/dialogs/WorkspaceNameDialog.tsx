import { useShallow } from 'zustand/react/shallow'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, RefObject } from 'react'
import { CircleAlert, RefreshCw, TriangleAlert } from 'lucide-react'
import { revalidateLogic, useForm } from '@tanstack/react-form'
import { workspaceFormSchema } from '@/features/workspace/dialogs/schemas'
import { useWorkspace } from '@/state/workspace'
import type { WorktreeRecord, WorktreeState } from '../../../../../shared/contracts'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { abbreviateHomePath } from '@/lib/utils'

export interface WorkspaceNameTarget {
  projectPath: string
  name: string
  id?: string
  worktree?: WorktreeRecord
  scan?: WorktreeState
}

export function WorkspaceNameDialog({
  target: workspaceDialog,
  dialog: workspaceNameDialog,
  trigger: workspaceDialogTrigger,
  onClose,
  onCreated,
}: {
  target: WorkspaceNameTarget | undefined
  dialog: Pick<ComponentProps<typeof Dialog>, 'open' | 'onOpenChangeComplete'>
  trigger: RefObject<HTMLElement | null>
  onClose: () => void
  onCreated: (projectPath: string) => void
}) {
  const state = useWorkspace(
    useShallow((currentState) => ({
      removingWorkspace: currentState.removingWorkspace,
      renameWorkspace: currentState.renameWorkspace,
      newWorkspace: currentState.newWorkspace,
      worktreeScans: currentState.worktreeScans,
      creatingWorktree: currentState.creatingWorktree,
      removeWorktree: currentState.removeWorktree,
    })),
  )
  const [savingWorkspace, setSavingWorkspace] = useState(false)
  const [workspaceSaveError, setWorkspaceSaveError] = useState<string>()
  const workspaceSavePending = useRef(false)
  const [checkingWorktree, setCheckingWorktree] = useState(false)
  const [checkAttempt, setCheckAttempt] = useState(0)
  const editingRecord = workspaceDialog?.worktree
  const editingScan =
    (editingRecord &&
      state.worktreeScans[editingRecord.projectPath]?.entries.find(
        (entry) => entry.record.id === editingRecord.id,
      )) ||
    workspaceDialog?.scan
  const worktreeMissing = editingScan?.status === 'missing'
  const nameDisabled = savingWorkspace || worktreeMissing
  const workspaceForm = useForm({
    defaultValues: { name: workspaceDialog?.name || '' },
    validationLogic: revalidateLogic({ mode: 'change' }),
    validators: { onDynamic: workspaceFormSchema },
    onSubmit: async ({ value }) => {
      if (
        !workspaceNameDialog.open ||
        !workspaceDialog ||
        worktreeMissing ||
        workspaceSavePending.current ||
        state.removingWorkspace
      )
        return
      workspaceSavePending.current = true
      setSavingWorkspace(true)
      setWorkspaceSaveError(undefined)
      try {
        const name = value.name.trim()
        const saved = workspaceDialog.id
          ? state.renameWorkspace(workspaceDialog.id, name)
          : await state.newWorkspace(workspaceDialog.projectPath, name)
        if (saved) {
          if (!workspaceDialog.id) onCreated(workspaceDialog.projectPath)
          onClose()
        } else setWorkspaceSaveError('无法保存工作区，请检查名称或稍后重试。')
      } catch (cause) {
        setWorkspaceSaveError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        workspaceSavePending.current = false
        setSavingWorkspace(false)
      }
    },
  })

  useEffect(() => {
    if (!editingRecord) return
    let disposed = false
    // Worktree checks are external requests; lock the dialog while refreshing their snapshot.
    // oxlint-disable-next-line react/set-state-in-effect
    setCheckingWorktree(true)
    setWorkspaceSaveError(undefined)
    void useWorkspace
      .getState()
      .refreshWorktrees(editingRecord.projectPath)
      .then((scan) => {
        if (!disposed && !scan)
          setWorkspaceSaveError('未取得本次检查结果，请重新打开「编辑工作区」重试。')
      })
      .catch((error) => {
        if (!disposed) setWorkspaceSaveError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (!disposed) setCheckingWorktree(false)
      })
    return () => {
      disposed = true
    }
  }, [editingRecord, checkAttempt])

  useLayoutEffect(() => {
    if (!workspaceDialog) return
    workspaceForm.reset({ name: workspaceDialog.name }, { keepDefaultValues: true })
    // Reset errors with each new dialog target, before autofocus.
    // oxlint-disable-next-line react/set-state-in-effect
    setWorkspaceSaveError(undefined)
  }, [workspaceDialog, workspaceForm])
  return (
    <Dialog
      {...workspaceNameDialog}
      onOpenChange={(open, details) => {
        if (workspaceSavePending.current) {
          details.cancel()
          return
        }
        if (!open) onClose()
      }}
    >
      <DialogContent
        className="workspace-name-dialog max-h-[80vh] overflow-y-auto"
        showCloseButton={false}
        finalFocus={workspaceDialogTrigger}
      >
        <form
          className="workspace-name-form flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void workspaceForm.handleSubmit()
          }}
        >
          <DialogHeader className="workspace-name-header">
            <DialogTitle className="workspace-name-title">
              {workspaceDialog?.id ? '编辑工作区' : '新建工作区'}
            </DialogTitle>
          </DialogHeader>
          <FieldGroup className="workspace-name-fields">
            <workspaceForm.Field name="name">
              {(field) => {
                const invalid = field.state.meta.isTouched && !field.state.meta.isValid
                return (
                  <Field
                    className="workspace-name-field"
                    data-invalid={invalid}
                    data-disabled={nameDisabled}
                  >
                    <FieldLabel className="workspace-name-label" htmlFor="workspace-name">
                      工作区名称
                    </FieldLabel>
                    <Input
                      id="workspace-name"
                      name={field.name}
                      className="workspace-name-input"
                      value={field.state.value}
                      onChange={(event) => field.handleChange(event.target.value)}
                      onBlur={field.handleBlur}
                      disabled={nameDisabled}
                      required
                      autoComplete="off"
                      aria-invalid={invalid}
                      aria-describedby={invalid ? 'workspace-name-error' : undefined}
                    />
                    {invalid && (
                      <FieldError id="workspace-name-error" errors={field.state.meta.errors} />
                    )}
                  </Field>
                )
              }}
            </workspaceForm.Field>
          </FieldGroup>
          {editingRecord && (
            <section
              className="workspace-worktree-details flex flex-col gap-2 text-xs"
              aria-label="工作树信息"
            >
              <p className="workspace-worktree-path font-mono text-[0.6875rem] break-all text-app-muted-foreground [unicode-bidi:plaintext]">
                {abbreviateHomePath(editingRecord.path)}
              </p>
              {!checkingWorktree && editingScan?.error && (
                <Alert
                  variant={editingScan.status === 'unavailable' ? 'warning' : 'destructive'}
                  className="workspace-worktree-scan-error"
                >
                  {editingScan.status === 'unavailable' ? (
                    <TriangleAlert
                      className="workspace-worktree-scan-error-icon"
                      aria-hidden="true"
                    />
                  ) : (
                    <CircleAlert
                      className="workspace-worktree-scan-error-icon"
                      aria-hidden="true"
                    />
                  )}
                  <AlertDescription className="workspace-worktree-scan-error-message wrap-anywhere">
                    {editingScan.error}
                  </AlertDescription>
                  <AlertAction className="workspace-worktree-scan-error-action">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="workspace-worktree-rescan"
                      disabled={
                        savingWorkspace || !!state.removingWorkspace || state.creatingWorktree
                      }
                      onClick={() => setCheckAttempt((attempt) => attempt + 1)}
                    >
                      <RefreshCw className="workspace-worktree-rescan-icon" aria-hidden="true" />
                      重检
                    </Button>
                  </AlertAction>
                </Alert>
              )}
              {(editingRecord.origin === 'linked' || editingScan?.status !== 'ready') && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="workspace-worktree-unlink self-start"
                  disabled={
                    checkingWorktree ||
                    savingWorkspace ||
                    !!state.removingWorkspace ||
                    state.creatingWorktree
                  }
                  onClick={async () => {
                    if (workspaceSavePending.current) return
                    workspaceSavePending.current = true
                    setSavingWorkspace(true)
                    setWorkspaceSaveError(undefined)
                    try {
                      if (await state.removeWorktree(editingRecord.id, 'unlink')) onClose()
                    } finally {
                      workspaceSavePending.current = false
                      setSavingWorkspace(false)
                    }
                  }}
                >
                  移除工作区
                </Button>
              )}
            </section>
          )}
          {workspaceSaveError && (
            <Alert variant="destructive" className="workspace-name-error">
              <CircleAlert className="workspace-name-error-icon" aria-hidden="true" />
              <AlertDescription className="workspace-name-error-message wrap-anywhere">
                {workspaceSaveError}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter className="workspace-name-footer">
            <DialogClose
              render={<Button variant="outline" />}
              className="workspace-name-cancel"
              disabled={savingWorkspace}
            >
              {worktreeMissing ? '关闭' : '取消'}
            </DialogClose>
            {!worktreeMissing && (
              <Button
                type="submit"
                className="workspace-name-confirm"
                disabled={nameDisabled || !!state.removingWorkspace}
              >
                {workspaceDialog?.id ? '保存修改' : '创建工作区'}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
