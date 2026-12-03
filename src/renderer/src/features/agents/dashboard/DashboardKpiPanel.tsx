import { Badge } from '@/components/ui/badge'
import { formatCost } from '../analytics/pricing-values'
import { formatCompact, formatInt } from './dashboard-aggregation'
import type { RangeAggregate } from './dashboard-aggregation'

interface DashboardKpiPanelProps {
  aggregate: RangeAggregate
}

export function DashboardKpiPanel({ aggregate }: DashboardKpiPanelProps) {
  const inputPct = aggregate.total > 0 ? (aggregate.input / aggregate.total) * 100 : 0
  const outputPct = aggregate.total > 0 ? (aggregate.output / aggregate.total) * 100 : 0
  const cacheRate =
    aggregate.cacheRead !== null && aggregate.input > 0
      ? (aggregate.cacheRead / aggregate.input) * 100
      : null
  const thinkRate =
    aggregate.reasoning !== null && aggregate.output > 0
      ? (aggregate.reasoning / aggregate.output) * 100
      : null

  const cacheVal = aggregate.cacheRead ?? 0
  const thinkVal = aggregate.reasoning ?? 0
  const rawInputVal = Math.max(0, aggregate.input - cacheVal)
  const rawOutputVal = Math.max(0, aggregate.output - thinkVal)

  const cacheSegPct = aggregate.total > 0 ? (cacheVal / aggregate.total) * 100 : 0
  const rawInputSegPct = aggregate.total > 0 ? (rawInputVal / aggregate.total) * 100 : 0
  const rawOutputSegPct = aggregate.total > 0 ? (rawOutputVal / aggregate.total) * 100 : 0
  const thinkSegPct = aggregate.total > 0 ? (thinkVal / aggregate.total) * 100 : 0

  let pricingStatus = '暂无用量记录'
  if (aggregate.unpricedRecords > 0) {
    pricingStatus = aggregate.estimatedCost === null ? '用量未定价' : '部分用量未定价'
  } else if (aggregate.estimatedCost !== null) {
    pricingStatus = '全部用量已定价'
  }

  return (
    <section className="dashboard-section dashboard-kpi-section" aria-label="核心用量摘要">
      <div className="dashboard-kpi-ledger">
        <div className="dashboard-kpi-cell">
          <div className="dashboard-kpi-cell-head">
            <span className="dashboard-kpi-label">总 Token</span>
            {aggregate.deltaPercent !== null && (
              <Badge
                className="dashboard-delta-badge tabular-nums"
                variant={aggregate.deltaPercent >= 0 ? 'success' : 'warning'}
                title={`上一等长周期：${formatInt(aggregate.previousTotal ?? 0)} Token`}
              >
                {`${aggregate.deltaPercent >= 0 ? '+' : ''}${aggregate.deltaPercent.toFixed(1)}%`}
              </Badge>
            )}
          </div>
          <strong
            className="dashboard-kpi-value dashboard-kpi-value-hero tabular-nums"
            title={`${formatInt(aggregate.total)} Token`}
          >
            {formatCompact(aggregate.total)}
          </strong>
          <span className="dashboard-kpi-foot tabular-nums">
            <span className="dashboard-kpi-turn-label">会话轮次</span>
            <strong className="dashboard-kpi-turn-count">{formatInt(aggregate.turns)}</strong>
          </span>
        </div>

        <div className="dashboard-kpi-cell">
          <div className="dashboard-kpi-cell-head">
            <span className="dashboard-kpi-label">输入 Token</span>
            <span className="dashboard-kpi-ratio tabular-nums">
              {aggregate.total > 0 ? `${inputPct.toFixed(1)}%` : '—'}
            </span>
          </div>
          <strong
            className="dashboard-kpi-value tabular-nums"
            title={`${formatInt(aggregate.input)} Token`}
          >
            {formatCompact(aggregate.input)}
          </strong>
          <span className="dashboard-kpi-foot tabular-nums">
            <span>缓存命中</span>
            <strong>{cacheRate !== null ? `${cacheRate.toFixed(1)}%` : '—'}</strong>
          </span>
        </div>

        <div className="dashboard-kpi-cell">
          <div className="dashboard-kpi-cell-head">
            <span className="dashboard-kpi-label">输出 Token</span>
            <span className="dashboard-kpi-ratio tabular-nums">
              {aggregate.total > 0 ? `${outputPct.toFixed(1)}%` : '—'}
            </span>
          </div>
          <strong
            className="dashboard-kpi-value tabular-nums"
            title={`${formatInt(aggregate.output)} Token`}
          >
            {formatCompact(aggregate.output)}
          </strong>
          <span className="dashboard-kpi-foot tabular-nums">
            <span>思考占比</span>
            <strong>{thinkRate !== null ? `${thinkRate.toFixed(1)}%` : '—'}</strong>
          </span>
        </div>

        <div className="dashboard-kpi-cell">
          <div className="dashboard-kpi-cell-head">
            <span className="dashboard-kpi-label">预估费用</span>
            <span className="dashboard-kpi-ratio">USD</span>
          </div>
          <strong className="dashboard-kpi-value tabular-nums">
            {formatCost(aggregate.estimatedCost, aggregate.unpricedRecords)}
          </strong>
          <span className="dashboard-kpi-foot">{pricingStatus}</span>
        </div>
      </div>

      {aggregate.total > 0 && (
        <div className="dashboard-anatomy-strip">
          <div className="dashboard-anatomy-track" aria-hidden="true">
            {cacheSegPct > 0 && (
              <span
                className="dashboard-anatomy-seg dashboard-seg-cache"
                style={{ width: `${cacheSegPct}%` }}
              />
            )}
            {rawInputSegPct > 0 && (
              <span
                className="dashboard-anatomy-seg dashboard-seg-input"
                style={{ width: `${rawInputSegPct}%` }}
              />
            )}
            {rawOutputSegPct > 0 && (
              <span
                className="dashboard-anatomy-seg dashboard-seg-output"
                style={{ width: `${rawOutputSegPct}%` }}
              />
            )}
            {thinkSegPct > 0 && (
              <span
                className="dashboard-anatomy-seg dashboard-seg-think"
                style={{ width: `${thinkSegPct}%` }}
              />
            )}
          </div>
          <div className="dashboard-anatomy-legend tabular-nums">
            <span className="dashboard-legend-item">
              <i className="dashboard-swatch dashboard-seg-cache" aria-hidden="true" />
              {`缓存读取 ${aggregate.cacheRead === null ? '—' : formatCompact(cacheVal)}`}
            </span>
            <span className="dashboard-legend-item">
              <i className="dashboard-swatch dashboard-seg-input" aria-hidden="true" />
              {`${aggregate.cacheRead === null ? '总输入' : '常规输入'} ${formatCompact(rawInputVal)}`}
            </span>
            <span className="dashboard-legend-item">
              <i className="dashboard-swatch dashboard-seg-output" aria-hidden="true" />
              {`${aggregate.reasoning === null ? '总输出' : '常规输出'} ${formatCompact(rawOutputVal)}`}
            </span>
            {aggregate.reasoning !== null && (
              <span className="dashboard-legend-item">
                <i className="dashboard-swatch dashboard-seg-think" aria-hidden="true" />
                {`思考输出 ${formatCompact(thinkVal)}`}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

export function DashboardTtftInspector({ aggregate }: DashboardKpiPanelProps) {
  const hasTtft = aggregate.p50 !== null && aggregate.p95 !== null
  const tickSeconds = Math.max(1, Math.ceil((aggregate.p95 ?? 0) / 4000))
  const scaleMs = tickSeconds * 4000
  const p50Pos = ((aggregate.p50 ?? 0) / scaleMs) * 100
  const p95Pos = ((aggregate.p95 ?? 0) / scaleMs) * 100

  return (
    <section
      className="dashboard-inspector-section dashboard-ttft-section"
      aria-labelledby="dashboard-ttft-title"
    >
      <header className="dashboard-inspector-head">
        <h3 className="dashboard-inspector-title" id="dashboard-ttft-title">
          首 Token 延迟
        </h3>
      </header>

      <div className="dashboard-ttft-values">
        <div className="dashboard-ttft-metric">
          <span className="dashboard-ttft-label">P50</span>
          <strong className="dashboard-ttft-number dashboard-ttft-number-p50 tabular-nums">
            {aggregate.p50 !== null ? `${(aggregate.p50 / 1000).toFixed(2)}s` : '—'}
          </strong>
        </div>
        <div className="dashboard-ttft-metric text-center">
          <span className="dashboard-ttft-label">平均值</span>
          <strong className="dashboard-ttft-number dashboard-ttft-number-avg tabular-nums">
            {aggregate.ttftAvgMs !== null ? `${(aggregate.ttftAvgMs / 1000).toFixed(2)}s` : '—'}
          </strong>
        </div>
        <div className="dashboard-ttft-metric dashboard-ttft-metric-end">
          <span className="dashboard-ttft-label">P95</span>
          <strong className="dashboard-ttft-number dashboard-ttft-number-p95 tabular-nums">
            {aggregate.p95 !== null ? `${(aggregate.p95 / 1000).toFixed(2)}s` : '—'}
          </strong>
        </div>
      </div>

      <div className="dashboard-ttft-ruler" aria-hidden="true">
        <div className="dashboard-ttft-rail">
          {hasTtft && (
            <>
              <div
                className="dashboard-ttft-span"
                style={{
                  left: `${p50Pos}%`,
                  width: `${p95Pos - p50Pos}%`,
                }}
              />
              <div
                className="dashboard-ttft-dot dashboard-ttft-dot-p50"
                style={{ left: `${p50Pos}%` }}
              />
              <div
                className="dashboard-ttft-dot dashboard-ttft-dot-p95"
                style={{ left: `${p95Pos}%` }}
              />
            </>
          )}
        </div>
        <div className="dashboard-ttft-ticks tabular-nums">
          {[0, 1, 2, 3, 4].map((tick) => (
            <span className="dashboard-ttft-tick" key={tick}>
              {tick * tickSeconds}s
            </span>
          ))}
        </div>
      </div>
    </section>
  )
}
