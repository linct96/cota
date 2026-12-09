import { useEffect, useId, useRef, useState } from 'react'
import { CircleAlert, GitBranch } from 'lucide-react'
import { unwrap } from '../../../shared/contracts'
import type { ConfirmationRequest } from '../../../shared/contracts'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { abbreviateHomePath } from '@/lib/utils'

export function ConfirmationDialog() {
  const [{ request, open: awaitingReply }, setDialog] = useState<{
    request: ConfirmationRequest | null
    open: boolean
  }>({ request: null, open: false })
  const [error, setError] = useState<string>()
  const [responding, setResponding] = useState(false)
  const [exiting, setExiting] = useState(false)
  const responsePending = useRef(false)
  const cancelButton = useRef<HTMLButtonElement | null>(null)
  const descriptionId = useId()

  const confirmation = awaitingReply ? request : null
  const open = !exiting && !!confirmation
  const detail = confirmation?.detail
  const notices = confirmation?.notices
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

  async function respond(confirmed: boolean) {
    if (!open || responsePending.current) return
    responsePending.current = true
    setResponding(true)
    setError(undefined)
    try {
      unwrap(await window.desktop.respondToConfirmation(confirmation.id, confirmed))
      setDialog((current) =>
        current.request?.id === confirmation.id ? { ...current, open: false } : current,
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
        initialFocus={cancelButton}
        aria-describedby={[descriptionId, detailId, noticesId].filter(Boolean).join(' ')}
      >
        <AlertDialogHeader className="app-confirmation-header">
          <AlertDialogTitle className="app-confirmation-title">
            {confirmation?.title}
          </AlertDialogTitle>
          <AlertDialogDescription
            id={descriptionId}
            className="app-confirmation-description max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words"
          >
            {confirmation?.description}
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
          <Alert variant="destructive" className="app-confirmation-error">
            <CircleAlert className="app-confirmation-error-icon" aria-hidden="true" />
            <AlertDescription className="app-confirmation-error-message wrap-anywhere">
              {error}
            </AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter className="app-confirmation-footer">
          <AlertDialogCancel
            ref={cancelButton}
            className="app-confirmation-cancel"
            disabled={responding}
          >
            {confirmation?.confirmLabel ? '取消' : '知道了'}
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
