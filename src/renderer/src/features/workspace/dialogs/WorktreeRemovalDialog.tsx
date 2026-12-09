import { useEffect, useId, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  Clock,
  FolderX,
  GitBranch,
  LoaderCircle,
  Lock,
  ShieldAlert,
  TriangleAlert,
  Unlink,
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type {
  WorktreeChangeEntry,
  WorktreeRemovalFailure,
  WorktreeRemovalSnapshot,
} from '../../../../../shared/contracts'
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
import { parseWorktreeErrorMessage } from '@/lib/worktree-error'
import { abbreviateHomePath, cn } from '@/lib/utils'
import { useWorkspace } from '@/state/workspace'

function escalateTitle(kind?: string): string {
  switch (kind) {
    case 'dirty_worktree':
      return '确认强制删除工作树？'
    case 'occupied':
      return '工作树目录被占用'
    case 'git_remove_failed':
      return 'Git 清理未完成'
    default:
      return '无法删除工作树'
  }
}

interface RemovalNotice {
  text: string
  tone: 'success' | 'warning' | 'neutral'
}

function FailureTitleIcon({ failure }: { failure: WorktreeRemovalFailure }) {
  if (failure.directoryRemoved) {
    return (
      <ShieldAlert
        className="worktree-removal-title-icon size-4 shrink-0 text-destructive"
        aria-hidden="true"
      />
    )
  }
  if (failure.kind === 'initializing') {
    return (
      <LoaderCircle
        className="worktree-removal-title-icon size-4 shrink-0 text-warning motion-safe:animate-spin"
        aria-hidden="true"
      />
    )
  }
  if (failure.kind === 'checkout_changed' || failure.kind === 'snapshot_changed') {
    return (
      <Clock
        className="worktree-removal-title-icon size-4 shrink-0 text-warning"
        aria-hidden="true"
      />
    )
  }
  if (failure.blockers?.includes('LOCKED')) {
    return (
      <Lock
        className="worktree-removal-title-icon size-4 shrink-0 text-warning"
        aria-hidden="true"
      />
    )
  }
  if (failure.blockers?.includes('UNMANAGED')) {
    return (
      <Unlink
        className="worktree-removal-title-icon size-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    )
  }
  if (failure.blockers?.includes('OWNERSHIP_MISMATCH')) {
    return (
      <ShieldAlert
        className="worktree-removal-title-icon size-4 shrink-0 text-destructive"
        aria-hidden="true"
      />
    )
  }
  if (failure.blockers?.includes('MISSING_OR_UNKNOWN_PATH')) {
    return (
      <FolderX
        className="worktree-removal-title-icon size-4 shrink-0 text-destructive"
        aria-hidden="true"
      />
    )
  }
  return (
    <CircleAlert
      className="worktree-removal-title-icon size-4 shrink-0 text-destructive"
      aria-hidden="true"
    />
  )
}

const CHANGE_KIND_LABEL: Record<WorktreeChangeEntry['kind'], string> = {
  dirty: '修改',
  untracked: '未跟踪',
  ignored: '忽略',
}

function ChangeSummary({ snapshot }: { snapshot: WorktreeRemovalSnapshot }) {
  const total = snapshot.dirtyCount + snapshot.untrackedCount + snapshot.ignoredCount
  if (total === 0) return null
  const summaryParts: string[] = []
  if (snapshot.dirtyCount > 0) summaryParts.push(`${snapshot.dirtyCount} 个未提交修改`)
  if (snapshot.untrackedCount > 0) summaryParts.push(`${snapshot.untrackedCount} 个未跟踪文件`)
  if (snapshot.ignoredCount > 0) summaryParts.push(`${snapshot.ignoredCount} 项忽略内容`)
  const visible = snapshot.entries.slice(0, 8)
  const remaining = Math.max(0, total - visible.length)
  return (
    <div className="worktree-removal-changes flex min-w-0 flex-col gap-1.5 rounded-md border bg-muted/40 p-2">
      <div className="worktree-removal-changes-header flex items-center justify-between gap-2 text-[0.6875rem] font-medium text-foreground">
        <span className="worktree-removal-changes-summary">{summaryParts.join(' · ')}</span>
      </div>
      {visible.length > 0 && (
        <ul className="worktree-removal-changes-list flex max-h-32 flex-col gap-1 overflow-y-auto">
          {visible.map((entry) => (
            <li
              key={`${entry.kind}:${entry.path}`}
              className="worktree-removal-change-item flex min-w-0 items-center gap-1.5 text-[0.6875rem]"
            >
              <Badge
                variant={entry.kind === 'ignored' ? 'secondary' : 'warning'}
                className="worktree-removal-change-badge h-4 shrink-0 px-1 text-[0.625rem]"
              >
                {CHANGE_KIND_LABEL[entry.kind]}
              </Badge>
              <span className="worktree-removal-change-path min-w-0 truncate font-mono text-muted-foreground">
                {entry.path}
              </span>
            </li>
          ))}
        </ul>
      )}
      {remaining > 0 && (
        <span className="worktree-removal-changes-more text-[0.6875rem] text-muted-foreground">
          还有 {remaining} 项未展示
        </span>
      )}
    </div>
  )
}

export function WorktreeRemovalDialog() {
  const { session, removingWorkspace, executeWorktreeRemoval, closeWorktreeRemoval } = useWorkspace(
    useShallow((state) => ({
      session: state.worktreeRemoval,
      removingWorkspace: state.removingWorkspace,
      executeWorktreeRemoval: state.executeWorktreeRemoval,
      closeWorktreeRemoval: state.closeWorktreeRemoval,
    })),
  )

  const [exiting, setExiting] = useState(false)
  const cancelButton = useRef<HTMLButtonElement | null>(null)
  const descriptionId = useId()

  useEffect(
    () =>
      window.desktop.onExitProgress((progress) => {
        setExiting(!!progress)
      }),
    [],
  )

  const open = !exiting && !!session
  const phase = session?.phase
  const busy = phase === 'inspecting' || phase === 'executing' || Boolean(removingWorkspace)
  const check = session?.check
  const snapshot = session?.snapshot
  const failure = session?.failure
  const warning = session?.warning

  const title = (() => {
    if (!session) return ''
    if (phase === 'warning') return '工作树目录已删除'
    if (phase === 'failed') {
      if (failure?.kind === 'config_persist_failed') return '目录已删除，登记保存失败'
      if (failure?.directoryRemoved) return '目录已删除，Git 清理未完成'
      if (failure?.kind === 'checkout_changed' || failure?.kind === 'snapshot_changed')
        return '删除确认已过期'
      return '无法删除工作树'
    }
    if (phase === 'escalate') return escalateTitle(failure?.kind)
    if (phase === 'executing') return '正在删除工作树'
    if (phase === 'inspecting') return '删除工作树'
    return '删除工作树？'
  })()

  const branchName = check?.currentBranch || undefined
  const path = check?.worktreePath || session?.path

  const canForceDelete = phase === 'escalate'
  const awaitingConfirmation = phase === 'confirm' || canForceDelete

  const notices: RemovalNotice[] = []
  if (awaitingConfirmation && check) {
    if (phase === 'confirm' && branchName && check.branchMerged === true)
      notices.push({ text: '本地分支已合并', tone: 'success' })
    else if (branchName && check.branchMerged === false)
      notices.push({ text: '本地分支有未合并提交', tone: 'warning' })
    else if (branchName && check.branchMerged === undefined)
      notices.push({ text: '无法确认分支合并状态，删除可能丢失未合并提交', tone: 'warning' })
    if (check.liveTerminalIds.length > 0 && !failure?.terminalsClosed)
      notices.push({
        text: `将关闭 ${check.liveTerminalIds.length} 个运行中终端`,
        tone: 'neutral',
      })
  }

  const parsedFailure = failure ? parseWorktreeErrorMessage(failure.message) : undefined
  const parsedWarning = warning ? parseWorktreeErrorMessage(warning.message) : undefined

  const confirmDestructive = canForceDelete || (Boolean(branchName) && check?.branchMerged !== true)
  const isCriticalFailure = phase === 'failed' && Boolean(failure?.directoryRemoved)

  const hasDescription = Boolean(
    (phase === 'warning' && parsedWarning) || (phase === 'failed' && failure && parsedFailure),
  )

  useEffect(() => {
    if (open && !busy) cancelButton.current?.focus()
  }, [open, busy, phase])

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return
        if (busy) {
          details.cancel()
          return
        }
        closeWorktreeRemoval()
      }}
    >
      <AlertDialogContent
        className="worktree-removal-dialog max-h-[85vh] overflow-y-auto"
        initialFocus={busy ? undefined : cancelButton}
        aria-describedby={hasDescription ? descriptionId : undefined}
      >
        <AlertDialogHeader className="worktree-removal-header place-items-start gap-1.5 text-left">
          <AlertDialogTitle
            data-critical={isCriticalFailure || undefined}
            className={cn(
              'worktree-removal-title flex items-center gap-2',
              isCriticalFailure && 'text-destructive',
            )}
          >
            {busy ? (
              <LoaderCircle
                className="worktree-removal-spinner size-4 shrink-0 text-muted-foreground motion-safe:animate-spin"
                aria-hidden="true"
              />
            ) : phase === 'warning' ? (
              <TriangleAlert
                className="worktree-removal-title-icon size-4 shrink-0 text-warning"
                aria-hidden="true"
              />
            ) : (
              phase === 'failed' && failure && <FailureTitleIcon failure={failure} />
            )}
            <span>{title}</span>
          </AlertDialogTitle>
          {phase === 'warning' && parsedWarning && (
            <AlertDialogDescription
              id={descriptionId}
              className="worktree-removal-warning-message max-h-[35vh] overflow-y-auto whitespace-pre-wrap break-words"
            >
              {parsedWarning.summary}
            </AlertDialogDescription>
          )}
          {phase === 'failed' && failure && parsedFailure && (
            <AlertDialogDescription
              id={descriptionId}
              className="worktree-removal-error-message max-h-[35vh] overflow-y-auto whitespace-pre-wrap break-words"
            >
              {parsedFailure.summary}
            </AlertDialogDescription>
          )}
        </AlertDialogHeader>

        {(branchName || path) && (
          <div
            data-boxed={phase === 'failed' || phase === 'warning' || undefined}
            className={cn(
              'worktree-removal-detail flex min-w-0 flex-col gap-1',
              (phase === 'failed' || phase === 'warning') &&
                'rounded-md border bg-muted/40 px-2.5 py-2',
            )}
          >
            {branchName && (
              <div className="worktree-removal-branch flex min-w-0 items-center gap-1.5">
                <GitBranch
                  className="worktree-removal-branch-icon size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="worktree-removal-branch-name min-w-0 font-mono text-xs font-medium wrap-anywhere text-foreground">
                  {branchName}
                </span>
              </div>
            )}
            {path && (
              <span className="worktree-removal-path min-w-0 font-mono text-[0.6875rem] wrap-anywhere text-muted-foreground">
                {abbreviateHomePath(path)}
              </span>
            )}
          </div>
        )}

        {notices.length > 0 && (
          <div className="worktree-removal-notices flex flex-wrap gap-1.5">
            {notices.map((notice) => {
              const variant =
                notice.tone === 'success'
                  ? 'success'
                  : notice.tone === 'warning'
                    ? 'warning'
                    : 'secondary'
              return (
                <Badge
                  key={notice.text}
                  variant={variant}
                  data-tone={notice.tone}
                  className="worktree-removal-notice"
                >
                  {notice.tone === 'success' && (
                    <Check className="worktree-removal-notice-icon" aria-hidden="true" />
                  )}
                  <span className="worktree-removal-notice-label">{notice.text}</span>
                </Badge>
              )
            })}
          </div>
        )}

        {awaitingConfirmation && snapshot && <ChangeSummary snapshot={snapshot} />}

        <AlertDialogFooter className="worktree-removal-footer flex-wrap">
          <AlertDialogCancel ref={cancelButton} className="worktree-removal-cancel" disabled={busy}>
            {phase === 'warning' ? '知道了' : phase === 'failed' ? '关闭' : '取消'}
          </AlertDialogCancel>

          {awaitingConfirmation && (
            <AlertDialogAction
              variant={confirmDestructive ? 'destructive' : 'default'}
              className="worktree-removal-confirm"
              disabled={busy}
              onClick={() => void executeWorktreeRemoval(canForceDelete ? 'physical' : 'git')}
            >
              {canForceDelete ? '强制删除' : '删除'}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
