import { useEffect, useId, useRef, useState } from 'react'
import { GitBranch } from 'lucide-react'
import { unwrap } from '../../../shared/contracts'
import type { ConfirmationRequest } from '../../../shared/contracts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { abbreviateHomePath, cn } from '@/lib/utils'
import { useWorkspace } from '@/state/workspace'

export function ConfirmationDialog() {
  const removal = useWorkspace((state) => state.worktreeRemoval)
  const [{ request, open: awaitingReply, confirmed: replyChoice }, setDialog] = useState<{
    request: ConfirmationRequest | null
    open: boolean
    confirmed?: boolean
  }>({ request: null, open: false })
  const [error, setError] = useState<string>()
  const [responding, setResponding] = useState(false)
  const [exiting, setExiting] = useState(false)
  const responsePending = useRef(false)
  const cancelButton = useRef<HTMLButtonElement | null>(null)
  const descriptionId = useId()
  const worktreeRequest = request?.worktreeRemovalId === removal?.id && !!removal
  const confirmation =
    awaitingReply && (!request?.worktreeRemovalId || (worktreeRequest && !removal.outcome))
      ? request
      : null
  const activeRemoval = confirmation && !worktreeRequest ? undefined : removal
  const outcome = activeRemoval?.outcome
  const busy = !!activeRemoval && !confirmation && !outcome
  const open = !exiting && (!!confirmation || !!activeRemoval)
  const displayRequest =
    confirmation ?? (!activeRemoval && !request?.worktreeRemovalId ? request : null)
  const actionName = activeRemoval?.mode === 'unlink' ? '移除工作区' : '删除工作树'
  const title = outcome
    ? outcome.kind === 'warning' || outcome.directoryRemoved
      ? '工作树目录已删除'
      : `无法${actionName}`
    : displayRequest?.title || actionName
  const description =
    outcome?.message ??
    displayRequest?.description ??
    (worktreeRequest && replyChoice !== undefined
      ? replyChoice
        ? `正在${actionName}…`
        : '正在取消…'
      : '正在检查工作树…')
  const detail =
    displayRequest?.detail || (activeRemoval?.path ? { path: activeRemoval.path } : undefined)
  const notices = displayRequest?.notices
  const focusDismiss = open && !!activeRemoval && !busy && !responding
  const detailId = detail?.label || detail?.path ? `${descriptionId}-detail` : ''
  const noticesId = notices?.length ? `${descriptionId}-notices` : ''

  useEffect(
    () =>
      window.desktop.onConfirmation((nextRequest) => {
        setError(undefined)
        setDialog({ request: nextRequest, open: true })
      }),
    [],
  )

  useEffect(
    () =>
      window.desktop.onExitProgress((progress) => {
        setExiting(!!progress)
        if (progress) setDialog((current) => ({ ...current, open: false }))
      }),
    [],
  )

  useEffect(() => {
    if (focusDismiss) cancelButton.current?.focus()
  }, [focusDismiss, outcome])

  async function respond(confirmed: boolean) {
    if (!open || !confirmation || responsePending.current) return
    responsePending.current = true
    setResponding(true)
    setError(undefined)
    try {
      unwrap(await window.desktop.respondToConfirmation(confirmation.id, confirmed))
      setDialog((current) =>
        current.request?.id === confirmation.id ? { ...current, open: false, confirmed } : current,
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      responsePending.current = false
      setResponding(false)
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return
        if (outcome && !responding) {
          setDialog({ request: null, open: false })
          useWorkspace.setState({ worktreeRemoval: undefined })
          return
        }
        details.cancel()
        void respond(false)
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen)
          setDialog((current) => (current.open ? current : { request: null, open: false }))
      }}
    >
      <AlertDialogContent
        className="app-confirmation-dialog max-h-[85vh] overflow-y-auto"
        initialFocus={busy ? undefined : cancelButton}
        aria-describedby={[descriptionId, detailId, noticesId].filter(Boolean).join(' ')}
      >
        <AlertDialogHeader className="app-confirmation-header">
          <AlertDialogTitle className="app-confirmation-title">{title}</AlertDialogTitle>
          <AlertDialogDescription
            id={descriptionId}
            role={outcome?.kind === 'error' ? 'alert' : busy || outcome ? 'status' : undefined}
            className={cn(
              'app-confirmation-description max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words',
              outcome?.kind === 'error' && 'text-destructive',
            )}
          >
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {detailId && detail && (
          <div id={detailId} className="app-confirmation-detail flex min-w-0 flex-col gap-1">
            {detail.label && (
              <div className="app-confirmation-detail-label flex min-w-0 items-center gap-1.5">
                <GitBranch
                  className="app-confirmation-detail-icon size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="app-confirmation-detail-name min-w-0 font-mono text-xs font-medium wrap-anywhere text-foreground">
                  {detail.label}
                </span>
              </div>
            )}
            {detail.path && (
              <span className="app-confirmation-detail-path min-w-0 font-mono text-[0.6875rem] wrap-anywhere text-muted-foreground">
                {abbreviateHomePath(detail.path)}
              </span>
            )}
          </div>
        )}
        {noticesId && notices && (
          <div id={noticesId} className="app-confirmation-notices flex flex-wrap gap-1.5">
            {notices.map((notice) => {
              const tone = notice.tone ?? 'warning'
              return (
                <Badge
                  key={notice.text}
                  variant={tone === 'warning' ? 'warning' : 'secondary'}
                  data-tone={tone}
                  className="app-confirmation-notice"
                >
                  <span className="app-confirmation-notice-dot" aria-hidden="true" />
                  <span className="app-confirmation-notice-label">{notice.text}</span>
                </Badge>
              )
            })}
          </div>
        )}
        {error && confirmation && (
          <p role="alert" className="app-confirmation-error text-xs text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter className="app-confirmation-footer">
          <AlertDialogCancel
            ref={cancelButton}
            className="app-confirmation-cancel"
            disabled={responding || busy}
          >
            {busy || displayRequest?.confirmLabel ? '取消' : '知道了'}
          </AlertDialogCancel>
          {confirmation?.confirmLabel && (
            <AlertDialogAction
              variant={confirmation.confirmVariant ?? 'destructive'}
              className="app-confirmation-confirm"
              disabled={responding}
              onClick={() => void respond(true)}
            >
              {confirmation.confirmLabel}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
