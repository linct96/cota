import { useMemo, useState } from 'react'
import { Antigravity, ClaudeCode, Grok, OpenAI, Pi } from '@lobehub/icons'
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ListFilter } from 'lucide-react'
import type { UsageProduct } from '../../../../../shared/usage-analytics'
import { Badge } from '@/components/ui/badge'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { formatCost } from '../analytics/pricing-values'
import { formatCompact, formatInt } from './dashboard-aggregation'
import type { BreakdownRow, DashboardDimension } from './dashboard-aggregation'

interface DashboardBreakdownTableProps {
  rows: BreakdownRow[]
  totalTokens: number
  dimension: DashboardDimension
  activeProducts: ReadonlySet<UsageProduct>
  onDimensionChange: (dimension: DashboardDimension) => void
  onToggleProduct: (product: UsageProduct) => void
}

type SortKey =
  | 'name'
  | 'total'
  | 'estimatedCost'
  | 'cacheRate'
  | 'thinkRate'
  | 'turns'
  | 'ttftAvgMs'
type SortDirection = 'ascending' | 'descending'

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

const PRODUCT_ICONS = {
  agy: Antigravity,
  claude: ClaudeCode,
  codex: OpenAI,
  grok: Grok,
  pi: Pi,
}

function formatPercent(value: number | null): string {
  return value !== null ? `${value.toFixed(1)}%` : '—'
}

export function DashboardBreakdownTable({
  rows,
  totalTokens,
  dimension,
  activeProducts,
  onDimensionChange,
  onToggleProduct,
}: DashboardBreakdownTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>('total')
  const [sortDir, setSortDir] = useState<SortDirection>('descending')
  const [sortAnnouncement, setSortAnnouncement] = useState('')

  const columns: { key: SortKey; label: string }[] = [
    { key: 'name', label: dimension === 'agent' ? 'Agent' : '模型' },
    { key: 'total', label: 'Token 消耗' },
    { key: 'estimatedCost', label: '预估费用' },
    { key: 'cacheRate', label: '缓存命中' },
    { key: 'thinkRate', label: '思考占比' },
    { key: 'turns', label: '轮次' },
    { key: 'ttftAvgMs', label: 'TTFT' },
  ]

  const sortedRows = useMemo(() => {
    const factor = sortDir === 'ascending' ? 1 : -1
    const metricValue = (row: BreakdownRow, key: SortKey): number | null => {
      switch (key) {
        case 'total':
          return row.total
        case 'estimatedCost':
          return row.estimatedCost
        case 'cacheRate':
          return row.cacheRead !== null && row.input > 0 ? (row.cacheRead / row.input) * 100 : null
        case 'thinkRate':
          return row.reasoning !== null && row.output > 0
            ? (row.reasoning / row.output) * 100
            : null
        case 'turns':
          return row.turns
        case 'ttftAvgMs':
          return row.ttftAvgMs
        default:
          return 0
      }
    }

    return rows.slice().sort((a, b) => {
      if (sortKey === 'name') return factor * collator.compare(a.name, b.name)
      const left = metricValue(a, sortKey)
      const right = metricValue(b, sortKey)
      if (left === null || right === null) {
        return left === right ? b.total - a.total : left === null ? 1 : -1
      }
      const diff = left - right
      return diff !== 0 ? factor * diff : b.total - a.total
    })
  }, [rows, sortDir, sortKey])

  const maxRowTotal = useMemo(
    () => rows.reduce((max, row) => (row.total > max ? row.total : max), 0),
    [rows],
  )

  const handleSort = (key: SortKey, label: string) => {
    const nextDir: SortDirection =
      sortKey === key ? (sortDir === 'ascending' ? 'descending' : 'ascending') : 'descending'
    setSortKey(key)
    setSortDir(nextDir)
    setSortAnnouncement(
      `已按${label}${nextDir === 'ascending' ? '升序' : '降序'}排列，共 ${rows.length} 项`,
    )
  }

  return (
    <section
      className="dashboard-section dashboard-breakdown-section"
      aria-labelledby="dashboard-breakdown-title"
    >
      <header className="dashboard-section-head">
        <h3 className="dashboard-section-title" id="dashboard-breakdown-title">
          消耗分布
        </h3>

        <ToggleGroup
          className="dashboard-dimension-switch"
          value={[dimension]}
          variant="segmented"
          size="sm"
          spacing={1}
          aria-label="分布维度"
          onValueChange={(values) => {
            const next = values[0] as DashboardDimension | undefined
            if (next) onDimensionChange(next)
          }}
        >
          <ToggleGroupItem className="dashboard-dimension-option" value="agent">
            按 Agent
          </ToggleGroupItem>
          <ToggleGroupItem className="dashboard-dimension-option" value="model">
            按模型
          </ToggleGroupItem>
        </ToggleGroup>
      </header>

      {rows.length > 0 ? (
        <>
          <Table
            className="dashboard-ledger-table"
            containerProps={{
              className: 'dashboard-ledger-scroll',
              role: 'region',
              'aria-labelledby': 'dashboard-breakdown-title',
              tabIndex: 0,
            }}
          >
            <TableCaption className="dashboard-ledger-caption sr-only">
              当前区间按 Agent 或模型统计的消耗与性能明细
            </TableCaption>
            <TableHeader className="dashboard-ledger-header">
              <TableRow className="dashboard-ledger-header-row hover:bg-transparent">
                {columns.map((col) => {
                  const isSorted = sortKey === col.key
                  const isCost = col.key === 'estimatedCost'
                  const SortIcon = !isSorted
                    ? ArrowUpDown
                    : sortDir === 'ascending'
                      ? ArrowUp
                      : ArrowDown
                  return (
                    <TableHead
                      className="dashboard-ledger-column p-0 text-2xs"
                      key={col.key}
                      scope="col"
                      data-column={isCost ? 'cost' : undefined}
                      aria-sort={isSorted ? sortDir : undefined}
                    >
                      <button
                        type="button"
                        className="dashboard-sort-button"
                        onClick={() => handleSort(col.key, col.label)}
                      >
                        <span className="dashboard-sort-label">{col.label}</span>
                        <SortIcon className="dashboard-sort-caret" aria-hidden="true" />
                      </button>
                    </TableHead>
                  )
                })}
              </TableRow>
            </TableHeader>
            <TableBody className="dashboard-ledger-body">
              {sortedRows.map((row) => {
                const share = totalTokens > 0 ? (row.total / totalTokens) * 100 : 0
                const relativeScale = maxRowTotal > 0 ? (row.total / maxRowTotal) * 100 : 0
                const cost = formatCost(row.estimatedCost, row.unpricedRecords)
                const costNote = row.unpricedRecords
                  ? `${formatInt(row.unpricedRecords)} 条用量未定价`
                  : undefined
                const cacheRateVal =
                  row.cacheRead !== null && row.input > 0 ? (row.cacheRead / row.input) * 100 : null
                const thinkRateVal =
                  row.reasoning !== null && row.output > 0
                    ? (row.reasoning / row.output) * 100
                    : null
                const cacheVal = row.cacheRead ?? 0
                const thinkVal = row.reasoning ?? 0
                const rawInputVal = Math.max(0, row.input - cacheVal)
                const rawOutputVal = Math.max(0, row.output - thinkVal)
                const cacheSegPct = row.total > 0 ? (cacheVal / row.total) * 100 : 0
                const inputSegPct = row.total > 0 ? (rawInputVal / row.total) * 100 : 0
                const outputSegPct = row.total > 0 ? (rawOutputVal / row.total) * 100 : 0
                const thinkSegPct = row.total > 0 ? (thinkVal / row.total) * 100 : 0

                const ProductIcon = row.product ? PRODUCT_ICONS[row.product] : null
                const canFilter = dimension === 'agent' && row.product !== undefined
                const isFocused =
                  canFilter && activeProducts.size === 1 && activeProducts.has(row.product!)

                return (
                  <TableRow
                    key={row.key}
                    className="dashboard-ledger-row motion-reduce:transition-none"
                    data-clickable={canFilter ? 'true' : undefined}
                    data-state={isFocused ? 'selected' : undefined}
                    onClick={canFilter ? () => onToggleProduct(row.product!) : undefined}
                  >
                    <TableCell
                      className="dashboard-ledger-cell dashboard-ledger-cell-entity"
                      data-sorted={sortKey === 'name' ? 'true' : undefined}
                    >
                      <div className="dashboard-entity-cell">
                        {ProductIcon && (
                          <span className="dashboard-entity-icon-wrap" aria-hidden="true">
                            <ProductIcon className="size-3.5 shrink-0" />
                          </span>
                        )}

                        <div className="dashboard-entity-copy">
                          <div className="dashboard-entity-primary">
                            {canFilter ? (
                              <button
                                type="button"
                                className="dashboard-entity-filter-button"
                                aria-pressed={isFocused}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  onToggleProduct(row.product!)
                                }}
                                title={isFocused ? '取消筛选' : `仅看 ${row.name}`}
                              >
                                <span className="dashboard-entity-name">{row.name}</span>
                              </button>
                            ) : (
                              <span className="dashboard-entity-name" title={row.name}>
                                {row.name}
                              </span>
                            )}

                            {canFilter &&
                              (isFocused ? (
                                <Badge
                                  className="dashboard-entity-filter-badge"
                                  variant="secondary"
                                >
                                  <Check data-icon="inline-start" aria-hidden="true" />
                                  已筛选
                                </Badge>
                              ) : (
                                <span className="dashboard-entity-filter-cue" aria-hidden="true">
                                  <ListFilter className="size-3" />
                                </span>
                              ))}
                          </div>

                          {row.sub && (
                            <span className="dashboard-entity-sub" title={row.sub}>
                              {row.sub}
                            </span>
                          )}
                        </div>
                      </div>
                    </TableCell>

                    <TableCell
                      className="dashboard-ledger-cell dashboard-ledger-cell-tokens tabular-nums"
                      data-sorted={sortKey === 'total' ? 'true' : undefined}
                      aria-label={`${formatInt(row.total)} Token，占比 ${share.toFixed(1)}%`}
                    >
                      <div className="dashboard-share-anatomy">
                        <div className="dashboard-share-anatomy-head">
                          <span
                            className="dashboard-share-tokens"
                            title={`${formatInt(row.total)} Token`}
                          >
                            {formatCompact(row.total)}
                          </span>
                          <span className="dashboard-share-percent">{`${share.toFixed(1)}%`}</span>
                        </div>
                        <span
                          className="dashboard-share-anatomy-rail"
                          aria-hidden="true"
                          title={`缓存 ${row.cacheRead === null ? '—' : formatCompact(cacheVal)} · ${row.cacheRead === null ? '总输入' : '常规输入'} ${formatCompact(rawInputVal)} · ${row.reasoning === null ? '总输出' : '常规输出'} ${formatCompact(rawOutputVal)}${thinkSegPct > 0 ? ` · 思考 ${formatCompact(thinkVal)}` : ''}`}
                        >
                          <span
                            className="dashboard-share-anatomy-bar"
                            style={{ width: `${Math.max(relativeScale, 3)}%` }}
                          >
                            {cacheSegPct > 0 && (
                              <span
                                className="dashboard-seg-cache"
                                style={{ width: `${cacheSegPct}%` }}
                              />
                            )}
                            {inputSegPct > 0 && (
                              <span
                                className="dashboard-seg-input"
                                style={{ width: `${inputSegPct}%` }}
                              />
                            )}
                            {outputSegPct > 0 && (
                              <span
                                className="dashboard-seg-output"
                                style={{ width: `${outputSegPct}%` }}
                              />
                            )}
                            {thinkSegPct > 0 && (
                              <span
                                className="dashboard-seg-think"
                                style={{ width: `${thinkSegPct}%` }}
                              />
                            )}
                          </span>
                        </span>
                      </div>
                    </TableCell>

                    <TableCell
                      className="dashboard-ledger-cell dashboard-ledger-cell-metric tabular-nums"
                      data-sorted={sortKey === 'estimatedCost' ? 'true' : undefined}
                      data-empty={row.estimatedCost === null ? 'true' : undefined}
                      title={costNote}
                    >
                      {cost}
                      {costNote && (
                        <span className="dashboard-cost-note sr-only">，{costNote}</span>
                      )}
                    </TableCell>

                    <TableCell
                      className="dashboard-ledger-cell dashboard-ledger-cell-metric tabular-nums"
                      data-sorted={sortKey === 'cacheRate' ? 'true' : undefined}
                      data-empty={cacheRateVal === null ? 'true' : undefined}
                    >
                      {formatPercent(cacheRateVal)}
                    </TableCell>

                    <TableCell
                      className="dashboard-ledger-cell dashboard-ledger-cell-metric tabular-nums"
                      data-sorted={sortKey === 'thinkRate' ? 'true' : undefined}
                      data-empty={thinkRateVal === null ? 'true' : undefined}
                    >
                      {formatPercent(thinkRateVal)}
                    </TableCell>

                    <TableCell
                      className="dashboard-ledger-cell dashboard-ledger-cell-metric tabular-nums"
                      data-sorted={sortKey === 'turns' ? 'true' : undefined}
                    >
                      {formatInt(row.turns)}
                    </TableCell>

                    <TableCell
                      className="dashboard-ledger-cell dashboard-ledger-cell-metric tabular-nums"
                      data-sorted={sortKey === 'ttftAvgMs' ? 'true' : undefined}
                      data-empty={row.ttftAvgMs === null ? 'true' : undefined}
                      title={
                        row.ttftSamples ? `${formatInt(row.ttftSamples)} 条样本的平均值` : undefined
                      }
                    >
                      {row.ttftAvgMs !== null ? `${(row.ttftAvgMs / 1000).toFixed(2)}s` : '—'}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          <output className="sr-only">{sortAnnouncement}</output>
        </>
      ) : (
        <Empty className="dashboard-breakdown-empty min-h-32 border-y py-8">
          <EmptyHeader>
            <EmptyTitle className="text-xs text-muted-foreground">
              当前范围内暂无消耗记录
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </section>
  )
}
