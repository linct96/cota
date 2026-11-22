import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitBranch,
  GitMerge,
  History,
  RefreshCw,
} from 'lucide-react'
import { toast } from 'sonner'
import { unwrap } from '../../../../../shared/contracts'
import type { ProjectWorkspace } from '../../../../../shared/contracts'
import type { GitCommit, GitComparison, GitHistory } from '../../../../../shared/source-control'
import { EMPTY_SOURCE_CONTROL, useSourceControl } from '@/state/source-control-store'
import { useWorkspace } from '@/state/workspace'
import { useLoadingIndicator } from '@/hooks/use-loading-indicator'
import { cn } from '@/lib/utils'
import { buildGitChangeTree } from '@/features/source-control/lib/source-control-tree'
import { FileTypeIcon } from '@/features/files/components/FileTypeIcon'
import { SourceFileExplorer } from './SourceFileExplorer'
import { SourceControlFileStats } from './SourceControlFileStats'
import { formatReviewRelativeTime } from './HostedReviewStatus'
import { FileTreeFile } from '@/components/ui/file-tree'
import { LoadingContent } from '@/components/LoadingContent'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Badge } from '@/components/ui/badge'
import { SourceControlSection } from './SourceControlSection'

function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function formatCommitDateGroup(date: string, now = Date.now()): string {
  const parsed = Date.parse(date)
  if (!Number.isFinite(parsed)) return '更早'
  const diffDays = Math.round((startOfLocalDay(now) - startOfLocalDay(parsed)) / 86_400_000)
  if (diffDays <= 0) return '今天'
  if (diffDays === 1) return '昨天'
  return '更早'
}

function formatCommitDateTime(date: string): string | undefined {
  if (!Number.isFinite(Date.parse(date))) return undefined
  return new Date(date).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
}

function groupCommitsByDate(commits: GitCommit[]): { label: string; items: GitCommit[] }[] {
  const now = Date.now()
  const groups: { label: string; items: GitCommit[] }[] = []
  for (const item of commits) {
    const label = formatCommitDateGroup(item.date, now)
    const last = groups.at(-1)
    if (last && last.label === label) last.items.push(item)
    else groups.push({ label, items: [item] })
  }
  return groups
}

function summarizeComparisonStats(entries: GitComparison['entries']): {
  additions: number
  deletions: number
} {
  let additions = 0
  let deletions = 0
  for (const entry of entries) {
    if (!entry.stats) continue
    additions += entry.stats.additions
    deletions += entry.stats.deletions
  }
  return { additions, deletions }
}

export function CommitList({
  commits,
  head,
  onSelect,
}: {
  commits: GitCommit[]
  head?: string | null
  onSelect: (commit: string) => void
}) {
  const [copiedOid, setCopiedOid] = useState<string | null>(null)
  const copyTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  async function copyCommitSha(oid: string) {
    try {
      await navigator.clipboard.writeText(oid)
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current)
      setCopiedOid(oid)
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedOid((current) => (current === oid ? null : current))
      }, 1200)
    } catch {
      toast.error('复制提交哈希失败。')
    }
  }

  const groups = groupCommitsByDate(commits)

  return (
    <div className="source-control-history-list isolate flex min-w-0 flex-col">
      {groups.map((group) => (
        <section
          key={group.label}
          className="source-control-history-group flex min-w-0 flex-col"
          aria-label={group.label}
        >
          <div className="source-control-history-group-header sticky top-0 z-10 flex items-center justify-between bg-background px-3 pt-2 pb-1.5 text-[0.625rem] font-semibold tracking-[0.02em] text-text-subtle">
            <span className="source-control-history-group-label">{group.label}</span>
            <span className="source-control-history-group-count tabular-nums">
              {group.items.length}
            </span>
          </div>
          <div className="source-control-history-group-list flex min-w-0 flex-col px-1.5">
            {group.items.map((item) => {
              const isHead = Boolean(head && item.oid === head)
              const isMerge = item.parents.length > 1
              const shortSha = item.oid.slice(0, 7)
              const fullTime = formatCommitDateTime(item.date)
              const copied = copiedOid === item.oid
              return (
                <div
                  key={item.oid}
                  className="source-control-history-commit relative flex min-w-0 items-stretch gap-2 px-1.5"
                >
                  <div className="source-control-history-rail relative flex w-3.5 shrink-0 justify-center pt-1.5">
                    {isMerge ? (
                      <span
                        className="source-control-history-node-merge relative z-1 mt-0.5 flex size-3.5 items-center justify-center rounded-full text-app-muted-foreground"
                        data-head={isHead}
                        title="合并提交"
                      >
                        <GitMerge className="size-3" aria-hidden="true" />
                      </span>
                    ) : (
                      <span
                        className="source-control-history-node relative z-1 mt-1 size-2.5 shrink-0 rounded-full border-[1.5px] border-app-muted-foreground"
                        data-head={isHead}
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <div className="source-control-history-commit-content flex min-w-0 flex-1 flex-col gap-0.5 py-1.5">
                    <div className="source-control-history-commit-top flex min-w-0 items-center justify-between gap-1.5">
                      <button
                        type="button"
                        className="source-control-history-commit-trigger min-w-0 flex-1 truncate bg-transparent p-0 text-left text-xs leading-snug font-medium text-foreground"
                        title={item.subject || '（无提交标题）'}
                        onClick={() => onSelect(item.oid)}
                      >
                        {item.subject || '（无提交标题）'}
                      </button>
                      <span className="source-control-history-commit-actions relative z-1 flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="source-control-history-copy"
                          aria-label={`复制提交哈希 ${shortSha}`}
                          title={`复制提交哈希 ${shortSha}`}
                          onClick={() => void copyCommitSha(item.oid)}
                        >
                          {copied ? (
                            <Check className="text-success" aria-hidden="true" />
                          ) : (
                            <Copy aria-hidden="true" />
                          )}
                        </Button>
                        <ChevronRight
                          className="source-control-history-chevron pointer-events-none size-3 text-app-muted-foreground"
                          aria-hidden="true"
                        />
                      </span>
                    </div>
                    <div className="source-control-history-metadata flex min-w-0 items-center justify-between gap-2 text-2xs font-normal text-app-muted-foreground">
                      <span className="source-control-history-meta-left flex min-w-0 flex-1 items-center gap-1.5">
                        <code className="source-control-history-sha shrink-0 rounded-xs bg-foreground/6 px-1 py-px font-mono text-2xs text-text-normal tabular-nums">
                          {shortSha}
                        </code>
                        {isHead && (
                          <Badge
                            variant="secondary"
                            className="source-control-history-head-badge h-4 px-1.5 text-[0.625rem] font-semibold"
                          >
                            HEAD
                          </Badge>
                        )}
                        {isMerge && (
                          <Badge
                            variant="outline"
                            className="source-control-history-merge-badge h-4 px-1.5 text-[0.625rem] text-app-muted-foreground"
                          >
                            Merge
                          </Badge>
                        )}
                        <span className="source-control-history-author min-w-0 truncate">
                          {item.author}
                        </span>
                      </span>
                      <time
                        className="source-control-history-date shrink-0 whitespace-nowrap text-text-subtle tabular-nums"
                        dateTime={item.date}
                        title={fullTime}
                      >
                        {formatReviewRelativeTime(item.date)}
                      </time>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

export function ReviewFiles({
  workspaceId,
  comparison,
}: {
  workspaceId: string
  comparison: GitComparison
}) {
  const session = useSourceControl((state) => state.sessions[workspaceId] || EMPTY_SOURCE_CONTROL)
  const selectedDiff = session.activePinnedDiff || (session.preview ? session.selection : undefined)
  const nodes = useMemo(() => buildGitChangeTree(comparison.entries), [comparison])
  return (
    <div className="source-control-review-files flex min-w-0 flex-col gap-0.5">
      <SourceFileExplorer
        key={`${comparison.base}:${comparison.head}`}
        nodes={nodes}
        label={`${comparison.label}文件树`}
        selectedPath={
          selectedDiff?.area === 'review' &&
          selectedDiff.base === comparison.base &&
          selectedDiff.head === comparison.head
            ? selectedDiff.path
            : undefined
        }
        renderFile={(entry, name, itemProps) => {
          const selection = {
            ...entry,
            area: 'review' as const,
            base: comparison.base,
            head: comparison.head,
            label: comparison.label,
          }
          return (
            <FileTreeFile
              {...itemProps}
              path={entry.path}
              className="source-file-explorer-item source-control-review-file w-full min-w-0 justify-start gap-1.5"
              title={entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path}
              onClick={() => useWorkspace.getState().openDiff(workspaceId, selection)}
            >
              <ChevronRight
                className="source-file-explorer-chevron invisible size-3"
                aria-hidden="true"
              />
              <FileTypeIcon path={entry.path} submodule={entry.submodule} />
              <span className="source-control-review-path min-w-0 flex-1 truncate text-left">
                {name}
              </span>
              <SourceControlFileStats stats={entry.stats} />
              <span className="source-control-review-status shrink-0 font-mono text-app-muted-foreground">
                {entry.status}
              </span>
            </FileTreeFile>
          )
        }}
      />
    </div>
  )
}

export function CommitHistoryContent({
  workspace,
  active,
  head,
  base,
  branch,
  showToolbar = false,
  render,
}: {
  workspace: ProjectWorkspace
  active: boolean
  head?: string | null
  base?: string
  branch?: string | null
  showToolbar?: boolean
  render?: (history: GitHistory | undefined, content: ReactNode) => ReactNode
}) {
  const target = useMemo(
    () => ({ projectPath: workspace.projectPath, workspaceId: workspace.id }),
    [workspace.projectPath, workspace.id],
  )
  const historyKey = JSON.stringify([head, base])
  const [historyResult, setHistoryResult] = useState<{ key: string; history: GitHistory }>()
  const history = historyResult?.key === historyKey ? historyResult.history : undefined
  const loadedHistoryKey = useRef<string | undefined>(undefined)
  const [historyError, setHistoryError] = useState<string>()
  const [refreshing, setRefreshing] = useState(false)
  const [morePending, setMorePending] = useState(false)
  const generation = useRef(0)
  const refreshingRef = useRef(false)
  const failedActionRef = useRef<'refresh' | 'more'>('refresh')
  const paging = useRef<number | undefined>(undefined)
  const [detailRequest, setDetailRequest] = useState<{ commit: string; meta?: GitCommit }>({
    commit: '',
  })
  const loadedDetail = useRef<typeof detailRequest | undefined>(undefined)
  const [details, setDetails] = useState<{
    request: typeof detailRequest
    comparison?: GitComparison
    error?: string
  }>()
  const [detailCopied, setDetailCopied] = useState(false)
  const detailCopyTimerRef = useRef<number | undefined>(undefined)
  const commit = detailRequest.commit
  const selectedCommit = detailRequest.meta
  const detail = details?.request === detailRequest ? details : undefined
  const comparison = detail?.comparison
  const error = detail?.error || historyError
  const initialLoading = active && !history && !historyError
  const busy = active && (refreshing || morePending || initialLoading || (!!commit && !detail))
  const initialRefreshLoading = useLoadingIndicator(initialLoading)
  const manualRefreshLoading = useLoadingIndicator(refreshing, { delay: 0, minDuration: 500 })
  const refreshSpinning = manualRefreshLoading || initialRefreshLoading

  useEffect(() => {
    return () => {
      if (detailCopyTimerRef.current !== undefined) window.clearTimeout(detailCopyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const currentGeneration = generation
    const version = ++currentGeneration.current
    // Invalidate old pages before loading a new history or comparison snapshot.
    paging.current = undefined
    refreshingRef.current = false
    // oxlint-disable-next-line react/set-state-in-effect
    setMorePending(false)
    setRefreshing(false)
    setHistoryError(undefined)
    if (!active || head === undefined || loadedHistoryKey.current === historyKey) return
    window.desktop
      .gitHistory(target, { head: head ?? undefined, base })
      .then(unwrap)
      .then((page) => {
        if (version === generation.current) {
          loadedHistoryKey.current = historyKey
          setHistoryResult({ key: historyKey, history: page })
        }
      })
      .catch((cause) => {
        if (version === generation.current) {
          failedActionRef.current = 'refresh'
          setHistoryError(cause instanceof Error ? cause.message : String(cause))
        }
      })
    return () => {
      currentGeneration.current++
    }
  }, [active, head, base, historyKey, target])

  useEffect(() => {
    if (!active || !commit || loadedDetail.current === detailRequest) return
    let disposed = false
    window.desktop
      .gitCompare(target, { kind: 'commit', commit })
      .then(unwrap)
      .then((next) => {
        if (!disposed) {
          loadedDetail.current = detailRequest
          setDetails({ request: detailRequest, comparison: next })
        }
      })
      .catch((cause) => {
        if (!disposed)
          setDetails({
            request: detailRequest,
            error: cause instanceof Error ? cause.message : String(cause),
          })
      })
    return () => {
      disposed = true
    }
  }, [active, detailRequest, commit, target])

  async function refreshHistory() {
    if (!active || head === undefined || refreshingRef.current) return
    const version = ++generation.current
    paging.current = undefined
    refreshingRef.current = true
    setMorePending(false)
    setRefreshing(true)
    setHistoryError(undefined)
    try {
      const page = unwrap(
        await window.desktop.gitHistory(target, base ? { head: head ?? undefined, base } : {}),
      )
      if (version === generation.current) {
        loadedHistoryKey.current = historyKey
        setHistoryResult({ key: historyKey, history: page })
      }
    } catch (cause) {
      if (version === generation.current) {
        failedActionRef.current = 'refresh'
        setHistoryError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      if (version === generation.current) {
        refreshingRef.current = false
        setRefreshing(false)
      }
    }
  }

  async function loadMore() {
    if (!active || !history?.head || !history.more || paging.current !== undefined) return
    const version = generation.current
    paging.current = version
    setMorePending(true)
    setHistoryError(undefined)
    try {
      const page = unwrap(
        await window.desktop.gitHistory(target, {
          head: history.head,
          base,
          offset: history.commits.length,
        }),
      )
      if (version === generation.current)
        setHistoryResult((current) =>
          current?.key === historyKey && current.history.head === page.head
            ? {
                key: historyKey,
                history: { ...page, commits: [...current.history.commits, ...page.commits] },
              }
            : current,
        )
    } catch (cause) {
      if (version === generation.current) {
        failedActionRef.current = 'more'
        setHistoryError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      if (paging.current === version) {
        paging.current = undefined
        setMorePending(false)
      }
    }
  }

  async function copyDetailSha(oid: string) {
    try {
      await navigator.clipboard.writeText(oid)
      if (detailCopyTimerRef.current !== undefined) window.clearTimeout(detailCopyTimerRef.current)
      setDetailCopied(true)
      detailCopyTimerRef.current = window.setTimeout(() => setDetailCopied(false), 1200)
    } catch {
      toast.error('复制提交哈希失败。')
    }
  }

  const branchLabel = branch === null ? '分离头指针' : branch || 'HEAD'
  const detailStats = comparison ? summarizeComparisonStats(comparison.entries) : undefined
  const detailTime = selectedCommit ? formatCommitDateTime(selectedCommit.date) : undefined

  const content = (
    <div
      className="source-control-commit-history flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-busy={busy}
    >
      {showToolbar && !commit && (
        <div className="source-control-history-toolbar flex h-9 min-w-0 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-2">
          <div className="source-control-history-branch flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium text-foreground">
            <GitBranch
              className="source-control-history-branch-icon size-3.5 shrink-0 text-app-muted-foreground"
              aria-hidden="true"
            />
            <span
              className="source-control-history-branch-name min-w-0 truncate"
              title={branchLabel}
            >
              {branchLabel}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="source-control-history-refresh shrink-0"
            aria-label="刷新提交历史"
            aria-busy={refreshing}
            title="刷新提交历史"
            disabled={!active}
            onClick={() => void refreshHistory()}
          >
            <RefreshCw
              className={cn(
                'source-control-history-refresh-icon',
                refreshSpinning && 'motion-safe:animate-spin',
              )}
              aria-hidden="true"
            />
          </Button>
        </div>
      )}
      {commit && (
        <nav
          className="source-control-history-navigation flex h-9 min-w-0 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-2"
          aria-label="提交详情导航"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="source-control-history-back"
            onClick={() => {
              setDetailCopied(false)
              setDetailRequest({ commit: '' })
            }}
          >
            <ArrowLeft className="source-control-history-back-icon" data-icon="inline-start" />
            返回列表
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="source-control-history-detail-copy font-mono text-2xs text-app-muted-foreground tabular-nums"
            aria-label={`复制提交哈希 ${commit.slice(0, 7)}`}
            title={`复制完整提交哈希 ${commit}`}
            onClick={() => void copyDetailSha(commit)}
          >
            {detailCopied ? (
              <Check className="text-success" data-icon="inline-start" aria-hidden="true" />
            ) : (
              <Copy data-icon="inline-start" aria-hidden="true" />
            )}
            {commit.slice(0, 7)}
          </Button>
        </nav>
      )}
      <div className="source-control-review-body flex min-h-0 flex-1 flex-col overflow-auto overscroll-contain">
        {error && (
          <div className="source-control-history-error-wrap px-2 pt-2">
            <Alert variant="destructive" className="source-control-review-error">
              <AlertDescription className="source-control-review-error-detail whitespace-pre-wrap break-words select-text">
                {error}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="source-control-history-retry"
                  disabled={busy}
                  onClick={() => {
                    if (detail?.error) setDetailRequest({ ...detailRequest })
                    else if (history && failedActionRef.current === 'more') void loadMore()
                    else void refreshHistory()
                  }}
                >
                  重试
                </Button>
              </AlertAction>
            </Alert>
          </div>
        )}
        <LoadingContent
          pending={busy && !(commit ? comparison : history)}
          label={
            commit ? '正在加载提交改动' : base ? '正在加载比较范围内的提交' : '正在加载提交历史'
          }
        >
          {!commit && (
            <>
              {history && !history.commits.length && (
                <Empty className="source-control-history-empty">
                  <EmptyHeader className="source-control-history-empty-header">
                    <EmptyMedia variant="icon" className="source-control-history-empty-media">
                      <History className="source-control-history-empty-icon" aria-hidden="true" />
                    </EmptyMedia>
                    <EmptyTitle className="source-control-history-empty-title">
                      {base ? '暂无提交差异' : '暂无提交'}
                    </EmptyTitle>
                    {base && (
                      <EmptyDescription className="source-control-history-empty-description">
                        当前比较范围内没有新增提交。
                      </EmptyDescription>
                    )}
                  </EmptyHeader>
                </Empty>
              )}
              {!!history?.commits.length && (
                <CommitList
                  commits={history.commits}
                  head={history.head ?? head}
                  onSelect={(candidateCommit) => {
                    setDetailCopied(false)
                    setDetailRequest({
                      commit: candidateCommit,
                      meta: history.commits.find((item) => item.oid === candidateCommit),
                    })
                  }}
                />
              )}
              {history?.more && (
                <div className="source-control-history-more-wrap px-2 py-2">
                  <Button
                    type="button"
                    variant="project"
                    className="source-control-history-more w-full"
                    disabled={morePending}
                    onClick={() => void loadMore()}
                  >
                    <ChevronDown
                      className="source-control-history-more-icon"
                      data-icon="inline-start"
                      aria-hidden="true"
                    />
                    加载更多
                  </Button>
                </div>
              )}
            </>
          )}
          {comparison && (
            <>
              <header className="source-control-commit-summary flex shrink-0 flex-col gap-1.5 border-b border-border bg-muted/35 px-3 py-2.5">
                <h3 className="source-control-commit-subject text-xs leading-snug font-semibold text-foreground wrap-anywhere select-text">
                  {selectedCommit?.subject || comparison.label}
                </h3>
                {selectedCommit && (
                  <div className="source-control-commit-meta flex flex-wrap items-center gap-1.5 text-2xs text-app-muted-foreground tabular-nums">
                    <span className="source-control-commit-author">{selectedCommit.author}</span>
                    <span className="opacity-50" aria-hidden="true">
                      ·
                    </span>
                    <time
                      className="source-control-commit-time"
                      dateTime={selectedCommit.date}
                      title={detailTime}
                    >
                      {formatReviewRelativeTime(selectedCommit.date)}
                      {detailTime ? `（${detailTime}）` : ''}
                    </time>
                  </div>
                )}
                <div className="source-control-commit-stats-bar flex items-center justify-between gap-2 border-t border-dashed border-border pt-1.5 text-2xs text-app-muted-foreground tabular-nums">
                  <span className="source-control-history-range min-w-0 truncate font-mono select-text">
                    {comparison.base?.slice(0, 7) || '空树'} → {comparison.head.slice(0, 7)}
                  </span>
                  <span className="source-control-commit-totals flex shrink-0 items-center gap-1.5">
                    <span>{comparison.entries.length} 个文件</span>
                    {detailStats && detailStats.additions > 0 && (
                      <span className="text-source-control-stat-added">
                        +{detailStats.additions}
                      </span>
                    )}
                    {detailStats && detailStats.deletions > 0 && (
                      <span className="text-source-control-stat-removed">
                        -{detailStats.deletions}
                      </span>
                    )}
                  </span>
                </div>
              </header>
              <div className="source-control-commit-files flex flex-col px-2 py-2">
                {!comparison.entries.length && (
                  <Empty className="source-control-comparison-empty">
                    <EmptyHeader className="source-control-comparison-empty-header">
                      <EmptyMedia variant="icon" className="source-control-comparison-empty-media">
                        <History aria-hidden="true" />
                      </EmptyMedia>
                      <EmptyTitle className="source-control-comparison-empty-title">
                        此提交没有文件改动
                      </EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                )}
                <ReviewFiles workspaceId={workspace.id} comparison={comparison} />
              </div>
            </>
          )}
        </LoadingContent>
      </div>
    </div>
  )
  return render ? render(history, content) : content
}

export function ComparisonCommits({
  workspace,
  active,
  comparison,
  open,
  onOpenChange,
}: {
  workspace: ProjectWorkspace
  comparison: GitComparison
  active: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <CommitHistoryContent
      workspace={workspace}
      active={active}
      head={comparison.head}
      base={comparison.base ?? undefined}
      render={(history, content) => (
        <SourceControlSection
          open={open}
          onOpenChange={onOpenChange}
          title={
            <>
              <span className="source-control-comparison-commits-label">Commit 对比</span>
              {history && (
                <Badge variant="secondary" className="source-control-comparison-commits-count">
                  {history.commits.length}
                  {history.more ? '+' : ''}
                </Badge>
              )}
            </>
          }
        >
          {content}
        </SourceControlSection>
      )}
    />
  )
}
