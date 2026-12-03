import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ClaudeCode, Grok, OpenAI, Pi } from '@lobehub/icons'
import { ArrowUpRight, RefreshCw } from 'lucide-react'
import { ACCOUNT_PRODUCTS, supportsAutomaticUsageRefresh } from '../../../../../shared/accounts'
import type {
  AccountProduct,
  AccountProfile,
  AccountUsageWindow,
} from '../../../../../shared/accounts'
import { unwrap } from '../../../../../shared/contracts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAgents } from '@/features/agents/agents-store'
import {
  LOW_QUOTA_THRESHOLD,
  formatCompactResetTime,
  formatWindowLabel,
  planLabel,
  remainingQuotaPercent,
  supportsDualQuota,
  windowTimeProgress,
} from '@/features/agents/accounts/account-format'

const ACCOUNT_ORDER: AccountProduct[] = ['codex', 'claude', 'grok', 'pi']
const BLOCK_COUNT = 16
const FIVE_HOURS_MINUTES = 300
const SEVEN_DAYS_MINUTES = 10_080

const PRODUCT_ICONS = {
  codex: OpenAI,
  claude: ClaudeCode,
  grok: Grok,
  pi: Pi,
}

type CellFill = 'full' | 'half' | 'empty' | 'unknown'

function computeBlockCells(remaining: number | null): CellFill[] {
  if (remaining === null) return Array.from({ length: BLOCK_COUNT }, () => 'unknown')
  const exact = (Math.max(0, Math.min(100, remaining)) / 100) * BLOCK_COUNT
  const full = Math.floor(exact)
  const remainder = exact - full
  return Array.from({ length: BLOCK_COUNT }, (_, idx) => {
    if (idx < full) return 'full'
    if (idx === full && remainder >= 0.35) return 'half'
    return 'empty'
  })
}

interface QuotaRowDescriptor {
  label: string
  window: AccountUsageWindow | null
  defaultMinutes: number
}

function accountQuotaWindows(account: AccountProfile): QuotaRowDescriptor[] {
  if (supportsDualQuota(account)) {
    return [
      {
        label: formatWindowLabel(account.usagePrimary, '5h') ?? '5h',
        window: account.usagePrimary,
        defaultMinutes: FIVE_HOURS_MINUTES,
      },
      {
        label: formatWindowLabel(account.usageSecondary, '7d') ?? '7d',
        window: account.usageSecondary,
        defaultMinutes: SEVEN_DAYS_MINUTES,
      },
    ]
  }
  const windows: QuotaRowDescriptor[] = []
  if (account.usagePrimary) {
    windows.push({
      label: formatWindowLabel(account.usagePrimary, '5h') ?? '主窗口',
      window: account.usagePrimary,
      defaultMinutes: account.usagePrimary.windowMinutes ?? FIVE_HOURS_MINUTES,
    })
  }
  if (account.usageSecondary) {
    windows.push({
      label: formatWindowLabel(account.usageSecondary, '7d') ?? '次窗口',
      window: account.usageSecondary,
      defaultMinutes: account.usageSecondary.windowMinutes ?? SEVEN_DAYS_MINUTES,
    })
  }
  return windows
}

interface SnapshotEntry {
  product: AccountProduct
  account: AccountProfile | null
  totalAccounts: number
  error?: string
}

export function DashboardQuotaRail() {
  const navigate = useNavigate()
  const selectProduct = useAgents((state) => state.selectProduct)
  const refreshAccount = useAgents((state) => state.refreshAccount)
  const refreshing = useAgents((state) => state.refreshing)
  const usageRefreshStatuses = useAgents((state) => state.usageRefreshStatuses)
  const statusVersions = useAgents((state) => state.statusVersions)

  const [entries, setEntries] = useState<SnapshotEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [snapshotAt, setSnapshotAt] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())

  const versionStamp = ACCOUNT_ORDER.map((product) => statusVersions[product] ?? 0).join(':')
  const [reloadTick, setReloadTick] = useState(0)

  const fetchSnapshotEntries = useCallback(async (): Promise<SnapshotEntry[]> => {
    return Promise.all(
      ACCOUNT_ORDER.map(async (product): Promise<SnapshotEntry> => {
        try {
          const status = unwrap(await window.desktop.accounts.list(product))
          const active = status.profiles.find((profile) => profile.isActive) ?? null
          return { product, account: active, totalAccounts: status.profiles.length }
        } catch (error) {
          return {
            product,
            account: null,
            totalAccounts: 0,
            error: error instanceof Error ? error.message : '无法读取账号状态',
          }
        }
      }),
    )
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetchSnapshotEntries()
      .then((results) => {
        if (cancelled) return
        setEntries(results)
        const ts = Date.now()
        setSnapshotAt(ts)
        setNow(ts)
        setLoading(false)
      })
      .catch(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [fetchSnapshotEntries, versionStamp, reloadTick])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const anyRefreshing = entries.some((entry) => {
    const id = entry.account?.id
    if (!id) return false
    return Boolean(refreshing[id] || usageRefreshStatuses[id]?.refreshing)
  })

  const handleRefreshAll = async () => {
    const refreshable = entries
      .map((entry) => entry.account)
      .filter((account): account is AccountProfile =>
        Boolean(account && supportsAutomaticUsageRefresh(account)),
      )
    if (refreshable.length) {
      await Promise.allSettled(refreshable.map((account) => refreshAccount(account)))
    }
    setReloadTick((value) => value + 1)
  }

  const handleOpenAccounts = (product: AccountProduct) => {
    selectProduct(product)
    void navigate({ to: '/agents/accounts' })
  }

  const stampDate = new Date(snapshotAt)
  const stampText = `${String(stampDate.getHours()).padStart(2, '0')}:${String(stampDate.getMinutes()).padStart(2, '0')}`

  return (
    <section
      className="dashboard-inspector-section dashboard-quota-section"
      aria-labelledby="dashboard-quota-title"
    >
      <header className="dashboard-inspector-head">
        <h3 className="dashboard-inspector-title" id="dashboard-quota-title">
          实时额度
        </h3>
        <div className="dashboard-quota-head-actions">
          <span className="dashboard-inspector-meta tabular-nums">{stampText}</span>
          <Button
            className="dashboard-quota-refresh-button"
            variant="ghost"
            size="icon-xs"
            aria-label="刷新额度快照"
            title="刷新额度"
            disabled={loading || anyRefreshing}
            onClick={() => void handleRefreshAll()}
          >
            <RefreshCw
              className={anyRefreshing ? 'size-3 animate-spin' : 'size-3'}
              aria-hidden="true"
            />
          </Button>
        </div>
      </header>

      <div className="dashboard-quota-list">
        {loading && !entries.length
          ? ACCOUNT_ORDER.map((product) => (
              <div className="dashboard-quota-item" key={product}>
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="mt-2 h-2.5 w-full" />
              </div>
            ))
          : entries.map(({ product, account, totalAccounts, error }) => {
              const Icon = PRODUCT_ICONS[product]
              const windows = account ? accountQuotaWindows(account) : []
              const hasLow = windows.some(
                (item) =>
                  item.window !== null &&
                  remainingQuotaPercent(item.window.usedPercent) <= LOW_QUOTA_THRESHOLD,
              )
              const isBusy = Boolean(
                account && (refreshing[account.id] || usageRefreshStatuses[account.id]?.refreshing),
              )

              return (
                <article className="dashboard-quota-item" key={product}>
                  <div className="dashboard-quota-item-top">
                    <button
                      type="button"
                      className="dashboard-quota-identity-button"
                      onClick={() => handleOpenAccounts(product)}
                      title={`前往 ${ACCOUNT_PRODUCTS[product].name} 账号管理`}
                    >
                      <Icon className="dashboard-quota-icon size-3.5 shrink-0" aria-hidden="true" />
                      <strong className="dashboard-quota-product">
                        {ACCOUNT_PRODUCTS[product].name}
                      </strong>
                      <span className="dashboard-quota-alias">
                        {account
                          ? account.alias || account.email || ''
                          : totalAccounts > 0
                            ? `未启用 (${totalAccounts})`
                            : '未配置'}
                      </span>
                      <ArrowUpRight
                        className="dashboard-quota-jump-icon size-3 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </button>

                    {account && (
                      <Badge
                        className="dashboard-quota-status-badge"
                        variant={
                          account.needsReauthorization
                            ? 'destructive'
                            : hasLow
                              ? 'warning'
                              : 'secondary'
                        }
                      >
                        {account.needsReauthorization
                          ? '需重登'
                          : hasLow
                            ? '偏低'
                            : isBusy
                              ? '刷新中'
                              : account.planType
                                ? planLabel(account.planType)
                                : '正常'}
                      </Badge>
                    )}
                  </div>

                  {error ? (
                    <p className="dashboard-quota-error">{error}</p>
                  ) : !account ? null : windows.length > 0 ? (
                    <div className="dashboard-quota-windows">
                      {windows.map((item) => {
                        const remaining = item.window
                          ? remainingQuotaPercent(item.window.usedPercent)
                          : null
                        const isLow = remaining !== null && remaining <= LOW_QUOTA_THRESHOLD
                        const cells = computeBlockCells(remaining)
                        const remainingTimePct = windowTimeProgress(
                          item.window,
                          item.defaultMinutes,
                          now,
                        )
                        const resetText =
                          item.window?.resetsAt != null
                            ? formatCompactResetTime(item.window.resetsAt, now)
                            : '--'

                        return (
                          <div
                            className="dashboard-quota-row tabular-nums"
                            key={item.label}
                            data-state={remaining === null ? 'unknown' : isLow ? 'low' : 'normal'}
                          >
                            <progress
                              className="sr-only"
                              max={100}
                              value={remaining ?? undefined}
                              aria-label={`${ACCOUNT_PRODUCTS[product].name} ${item.label} 剩余额度`}
                            />
                            <span className="dashboard-quota-window-label">{item.label}</span>

                            <div className="dashboard-quota-meter">
                              {remainingTimePct !== null && (
                                <Tooltip>
                                  <TooltipTrigger
                                    render={
                                      <span
                                        className="dashboard-quota-time-marker"
                                        style={{ left: `${remainingTimePct}%` }}
                                        aria-label={`${item.label} 剩余时间 ${Math.round(remainingTimePct)}%`}
                                      />
                                    }
                                  >
                                    <svg width="6" height="4" viewBox="0 0 8 5" aria-hidden="true">
                                      <polygon points="0,0 8,0 4,5" fill="currentColor" />
                                    </svg>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {`${item.label} 窗口剩余时间 ${Math.round(remainingTimePct)}%`}
                                  </TooltipContent>
                                </Tooltip>
                              )}
                              <div className="dashboard-quota-cells" aria-hidden="true">
                                {cells.map((fill, idx) => (
                                  <span
                                    key={idx}
                                    className="dashboard-quota-cell"
                                    data-fill={fill}
                                  />
                                ))}
                              </div>
                            </div>

                            <span className="dashboard-quota-percent">
                              {remaining === null ? '--' : `${remaining}%`}
                            </span>
                            <span className="dashboard-quota-reset">{resetText}</span>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <span className="dashboard-quota-empty-text">无配额窗口</span>
                  )}
                </article>
              )
            })}
      </div>
    </section>
  )
}
