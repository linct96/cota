import { useEffect, useState } from 'react'
import { Check, CircleAlert, Copy, LoaderCircle, TriangleAlert, Unplug, X } from 'lucide-react'
import { unwrap } from '../../../../../shared/contracts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { describeTerminalError } from '@/features/terminal/lib/terminal-error'

export function TerminalHostReconnectingPill() {
  return (
    <output
      className="terminal-host-reconnecting-pill pointer-events-none absolute top-3 left-1/2 z-20 inline-flex h-8 -translate-x-1/2 items-center gap-2 rounded-full border px-3 text-xs font-medium"
      aria-live="polite"
    >
      <LoaderCircle
        className="terminal-host-reconnecting-icon size-3.5 shrink-0 animate-spin"
        aria-hidden="true"
      />
      <span className="terminal-host-reconnecting-label">正在恢复终端连接…</span>
    </output>
  )
}

export function TerminalHostStatusBanner({
  retrying,
  onRetry,
}: {
  retrying: boolean
  onRetry: () => void
}) {
  return (
    <div
      className="terminal-host-status-banner mx-2 mt-2 flex min-h-9 shrink-0 items-center justify-between gap-3 rounded-md border px-3 py-1.5 text-xs"
      role="alert"
    >
      <div className="terminal-host-status-leading flex min-w-0 items-center gap-2">
        <Unplug className="terminal-host-status-icon size-3.5 shrink-0" aria-hidden="true" />
        <span className="terminal-host-status-title truncate font-medium">终端连接已断开</span>
      </div>
      <div className="terminal-host-status-actions flex shrink-0 items-center gap-1.5">
        <Button
          className="terminal-host-status-retry"
          variant="default"
          size="sm"
          disabled={retrying}
          onClick={onRetry}
        >
          {retrying ? '正在重连…' : '重新连接'}
        </Button>
      </div>
    </div>
  )
}

export function TerminalPaneErrorOverlay({
  rawError,
  onRetry,
  retryLabel = '重试',
  onDismiss,
}: {
  rawError?: string
  onRetry?: () => void
  retryLabel?: string
  onDismiss?: () => void
}) {
  const [expandedDetail, setExpandedDetail] = useState<string>()
  const [copiedDetail, setCopiedDetail] = useState<string>()
  const { title, detail, tone } = describeTerminalError(rawError)
  const detailOpen = !!detail && expandedDetail === detail
  const copied = !!detail && copiedDetail === detail

  useEffect(() => {
    if (!copiedDetail) return
    const timer = window.setTimeout(() => setCopiedDetail(undefined), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedDetail])

  const copyDetail = () => {
    if (!detail) return
    void window.desktop
      .writeClipboard(detail)
      .then(unwrap)
      .then(() => setCopiedDetail(detail))
      .catch(console.error)
  }

  const Icon = tone === 'warning' ? TriangleAlert : CircleAlert

  return (
    <div
      className="terminal-pane-error-overlay absolute inset-x-2.5 top-2.5 z-10 flex flex-col overflow-hidden rounded-lg border text-xs"
      data-tone={tone}
      role="alert"
    >
      <div className="terminal-pane-error-main flex items-center justify-between gap-2 px-2.5 py-2">
        <div className="terminal-pane-error-info flex min-w-0 items-center gap-2">
          <Icon className="terminal-pane-error-icon size-3.5 shrink-0" aria-hidden="true" />
          <span className="terminal-pane-error-title truncate font-medium" title={title}>
            {title}
          </span>
        </div>
        <div className="terminal-pane-error-actions flex shrink-0 items-center gap-1">
          {detail && (
            <Button
              className="terminal-pane-error-detail-toggle"
              variant="ghost"
              size="xs"
              aria-expanded={detailOpen}
              onClick={() =>
                setExpandedDetail((current) => (current === detail ? undefined : detail))
              }
            >
              {detailOpen ? '收起' : '详情'}
            </Button>
          )}
          {onRetry && (
            <Button
              className="terminal-pane-error-retry"
              variant="default"
              size="xs"
              onClick={onRetry}
            >
              {retryLabel}
            </Button>
          )}
          {onDismiss && (
            <Button
              className="terminal-pane-error-dismiss"
              variant="ghost"
              size="icon-xs"
              aria-label="收起错误提示"
              title="收起提示"
              onClick={onDismiss}
            >
              <X className="terminal-pane-error-dismiss-icon" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      {detail && detailOpen && (
        <div className="terminal-pane-error-detail flex items-start justify-between gap-2 border-t px-2.5 py-2">
          <pre className="terminal-pane-error-code m-0 max-h-28 min-w-0 flex-1 overflow-auto font-mono text-[11px] leading-relaxed whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
            {detail}
          </pre>
          <Button
            className="terminal-pane-error-copy shrink-0"
            variant="outline"
            size="xs"
            onClick={copyDetail}
          >
            {copied ? (
              <>
                <Check className="terminal-pane-error-copy-icon" aria-hidden="true" />
                已复制
              </>
            ) : (
              <>
                <Copy className="terminal-pane-error-copy-icon" aria-hidden="true" />
                复制
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  )
}

export function TerminalStartupError({
  error,
  onRetry,
  onClose,
}: {
  error: string
  onRetry?: () => void
  onClose?: () => void
}) {
  return (
    <div
      className="terminal-startup-error absolute inset-0 z-10 flex items-center justify-center overflow-auto"
      role="alert"
    >
      <Empty className="terminal-startup-error-empty rounded-none p-6">
        <EmptyHeader className="terminal-startup-error-header">
          <EmptyMedia variant="icon" className="terminal-startup-error-media">
            <CircleAlert className="terminal-startup-error-icon" aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle className="terminal-startup-error-title">无法启动终端</EmptyTitle>
          <EmptyDescription className="terminal-startup-error-description whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
            {error}
          </EmptyDescription>
        </EmptyHeader>
        {(onRetry || onClose) && (
          <EmptyContent className="terminal-startup-error-actions flex-row justify-center">
            {onRetry && (
              <Button
                className="terminal-startup-error-retry"
                variant="default"
                size="sm"
                onClick={onRetry}
              >
                重试
              </Button>
            )}
            {onClose && (
              <Button
                className="terminal-startup-error-close"
                variant="outline"
                size="sm"
                onClick={onClose}
              >
                关闭面板
              </Button>
            )}
          </EmptyContent>
        )}
      </Empty>
    </div>
  )
}

export function TerminalExitedFooter({
  exitCode,
  reopenLabel,
  canReopen,
  canClose,
  onReopen,
  onClose,
}: {
  exitCode?: number
  reopenLabel: string
  canReopen: boolean
  canClose: boolean
  onReopen: () => void
  onClose: () => void
}) {
  const isFailure = exitCode !== undefined && exitCode !== 0
  return (
    <div className="terminal-exited-footer flex h-8.5 shrink-0 items-center justify-between gap-2 border-t px-3 text-xs">
      <output className="terminal-exited-summary flex min-w-0 items-center gap-2">
        <span className="terminal-exited-label text-app-muted-foreground">进程已结束</span>
        <Badge
          variant={isFailure ? 'destructive' : 'secondary'}
          className="terminal-exited-code rounded-sm px-1.5 font-mono"
        >
          exit {exitCode ?? '?'}
        </Badge>
      </output>
      <div className="terminal-exited-actions flex shrink-0 items-center gap-1.5">
        {canReopen && (
          <Button className="terminal-exited-reopen" variant="outline" size="xs" onClick={onReopen}>
            {reopenLabel}
          </Button>
        )}
        {canClose && (
          <Button className="terminal-exited-close" variant="ghost" size="xs" onClick={onClose}>
            关闭
          </Button>
        )}
      </div>
    </div>
  )
}
