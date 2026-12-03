import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartTooltip } from '@/components/ui/chart'
import type { ChartConfig } from '@/components/ui/chart'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  formatCompact,
  formatDotDate,
  formatInt,
  formatShortDate,
  mean,
  percentile,
  sumKnown,
} from './dashboard-aggregation'
import type { DashboardTrendMode, DayAggregate, HourAggregate } from './dashboard-aggregation'

interface DashboardTrendChartProps {
  daily: DayAggregate[]
  hourly: HourAggregate[]
  daysCount: number
  onDrillRange: (startIdx: number, endIdx: number) => void
}

type TrendGranularity = 'hourly' | 'daily' | 'weekly'

interface TrendBucket {
  key: string
  startIdx: number
  endIdx: number
  drillable: boolean
  label: string
  axisLabel: string
  input: number
  output: number
  total: number
  cacheRead: number
  uncachedInput: number
  regularOutput: number
  reasoning: number
  turns: number
  p50: number | null
  avg: number | null
  p95: number | null
}

const CHART_HEIGHT = 168
const CHART_MARGIN = { top: 10, right: 10, left: 4, bottom: 0 } as const
const INITIAL_DIMENSION = { width: 720, height: CHART_HEIGHT } as const
const HOURLY_TICK_INDICES = [0, 6, 12, 18, 23] as const
const NICE_STEP_MULTIPLIERS = [1, 2, 3, 5, 10] as const

function computeNiceTokenAxis(maxValue: number): {
  ticks: number[]
  format: (value: number) => string
} {
  const rawStep = Math.max(3, maxValue) / 3
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const normalized = rawStep / magnitude
  const multiplier = NICE_STEP_MULTIPLIERS.find((m) => m >= normalized) ?? 10
  const step = Math.max(1, Math.round(multiplier * magnitude))
  const ticks = [0, 1, 2, 3].map((idx) => idx * step)

  const unit =
    step >= 1_000_000_000
      ? { divisor: 1_000_000_000, suffix: 'B' }
      : step >= 1_000_000
        ? { divisor: 1_000_000, suffix: 'M' }
        : step >= 1_000
          ? { divisor: 1_000, suffix: 'K' }
          : { divisor: 1, suffix: '' }

  return {
    ticks,
    format: (value: number) => {
      if (value === 0) return '0'
      if (unit.divisor === 1) return formatInt(value)
      return `${Math.round(value / unit.divisor)}${unit.suffix}`
    },
  }
}

const TREND_CHART_CONFIG = {
  cacheRead: { label: '缓存读取', color: 'var(--dashboard-bar-cache)' },
  uncachedInput: { label: '常规输入', color: 'var(--dashboard-bar-input)' },
  regularOutput: { label: '常规输出', color: 'var(--dashboard-bar-output)' },
  reasoning: { label: '思考输出', color: 'var(--dashboard-bar-thinking)' },
  turns: { label: '轮次', color: 'var(--dashboard-bar-cache)' },
  p50: { label: 'P50', color: 'var(--dashboard-ttft-p50)' },
  avg: { label: '平均值', color: 'var(--primary)' },
  p95: { label: 'P95', color: 'var(--warning)' },
} satisfies ChartConfig

const BAR_CURSOR = {
  fill: 'color-mix(in oklab, var(--foreground) 4%, transparent)',
} as const

const LINE_CURSOR = {
  stroke: 'var(--border)',
  strokeDasharray: '3 3',
} as const

const padHour = (hour: number) => String(hour).padStart(2, '0')

function toBucket(base: Omit<TrendBucket, 'uncachedInput' | 'regularOutput'>): TrendBucket {
  return {
    ...base,
    uncachedInput: Math.max(0, base.input - base.cacheRead),
    regularOutput: Math.max(0, base.output - base.reasoning),
  }
}

interface DashboardTrendTooltipProps {
  active?: boolean
  label?: string | number
  payload?: readonly { payload?: unknown }[]
  mode: DashboardTrendMode
  bucketByKey: ReadonlyMap<string, TrendBucket>
}

function DashboardTrendTooltip({
  active,
  label,
  payload,
  mode,
  bucketByKey,
}: DashboardTrendTooltipProps) {
  if (!active) return null
  const firstPayload = payload?.[0]?.payload as TrendBucket | undefined
  const bucket = firstPayload ?? (label !== undefined ? bucketByKey.get(String(label)) : undefined)
  if (!bucket) return null

  return (
    <div className="dashboard-trend-tooltip" role="tooltip">
      <div className="dashboard-float-tooltip-date tabular-nums">{bucket.label}</div>
      <div className="dashboard-float-tooltip-value tabular-nums">
        {mode === 'tokens'
          ? `${formatInt(bucket.total)} Token`
          : mode === 'calls'
            ? `${formatInt(bucket.turns)} 轮`
            : bucket.avg !== null
              ? `平均值 ${(bucket.avg / 1000).toFixed(2)} s`
              : '无 TTFT 样本'}
      </div>
      <div className="dashboard-float-tooltip-meta tabular-nums">
        {mode === 'tokens' ? (
          <>
            <span>{`输入 ${formatCompact(bucket.input)}`}</span>
            <span>{`输出 ${formatCompact(bucket.output)}`}</span>
          </>
        ) : mode === 'calls' ? (
          <>
            <span>{`Token ${formatCompact(bucket.total)}`}</span>
            <span>
              {bucket.turns > 0
                ? `每轮 Token ${formatCompact(Math.round(bucket.total / bucket.turns))}`
                : '—'}
            </span>
          </>
        ) : (
          <>
            <span className="dashboard-tooltip-p50">
              {bucket.p50 !== null ? `P50 ${(bucket.p50 / 1000).toFixed(2)} s` : 'P50 —'}
            </span>
            <span>{bucket.p95 !== null ? `P95 ${(bucket.p95 / 1000).toFixed(2)} s` : 'P95 —'}</span>
            <span>{`${formatInt(bucket.turns)} 轮`}</span>
          </>
        )}
      </div>
    </div>
  )
}

export function DashboardTrendChart({
  daily,
  hourly,
  daysCount,
  onDrillRange,
}: DashboardTrendChartProps) {
  const [mode, setMode] = useState<DashboardTrendMode>('tokens')

  const { buckets, granularity } = useMemo((): {
    buckets: TrendBucket[]
    granularity: TrendGranularity
  } => {
    if (daysCount === 1 && daily.length === 1) {
      const day = daily[0]
      const dayLabel = formatDotDate(day.date)
      return {
        granularity: 'hourly',
        buckets: hourly.map((item) => {
          const hh = padHour(item.hour)
          return toBucket({
            key: `${day.date}T${hh}`,
            startIdx: day.index,
            endIdx: day.index,
            drillable: false,
            label: `${dayLabel} ${hh}:00–${hh}:59`,
            axisLabel: `${hh}:00`,
            input: item.input,
            output: item.output,
            total: item.total,
            cacheRead: item.cacheRead ?? 0,
            reasoning: item.reasoning ?? 0,
            turns: item.turns,
            p50: percentile(item.ttftMs, 0.5),
            avg: mean(item.ttftMs),
            p95: percentile(item.ttftMs, 0.95),
          })
        }),
      }
    }

    if (daily.length <= 95) {
      return {
        granularity: 'daily',
        buckets: daily.map((day) =>
          toBucket({
            key: day.date,
            startIdx: day.index,
            endIdx: day.index,
            drillable: true,
            label: formatDotDate(day.date),
            axisLabel: formatShortDate(day.date),
            input: day.input,
            output: day.output,
            total: day.total,
            cacheRead: day.cacheRead ?? 0,
            reasoning: day.reasoning ?? 0,
            turns: day.turns,
            p50: day.p50,
            avg: mean(day.ttftMs),
            p95: day.p95,
          }),
        ),
      }
    }

    const grouped: TrendBucket[] = []
    for (let i = 0; i < daily.length; i += 7) {
      const slice = daily.slice(i, i + 7)
      const first = slice[0]
      const last = slice[slice.length - 1]
      const ttft: number[] = []
      let input = 0
      let output = 0
      let total = 0
      let cacheRead: number | null = 0
      let reasoning: number | null = 0
      let turns = 0
      for (const day of slice) {
        input += day.input
        output += day.output
        total += day.total
        cacheRead = sumKnown(cacheRead, day.cacheRead)
        reasoning = sumKnown(reasoning, day.reasoning)
        turns += day.turns
        for (const ms of day.ttftMs) ttft.push(ms)
      }
      ttft.sort((a, b) => a - b)
      grouped.push(
        toBucket({
          key: `${first.date}:${last.date}`,
          startIdx: first.index,
          endIdx: last.index,
          drillable: true,
          label: `${formatShortDate(first.date)}–${formatShortDate(last.date)}`,
          axisLabel: formatShortDate(first.date),
          input,
          output,
          total,
          cacheRead: cacheRead ?? 0,
          reasoning: reasoning ?? 0,
          turns,
          p50: percentile(ttft, 0.5),
          avg: mean(ttft),
          p95: percentile(ttft, 0.95),
        }),
      )
    }
    return { granularity: 'weekly', buckets: grouped }
  }, [daily, daysCount, hourly])

  const bucketByKey = useMemo(() => {
    const map = new Map<string, TrendBucket>()
    for (const bucket of buckets) map.set(bucket.key, bucket)
    return map
  }, [buckets])

  const hasAnyData = useMemo(() => {
    if (mode === 'tokens') return buckets.some((b) => b.total > 0)
    if (mode === 'calls') return buckets.some((b) => b.turns > 0)
    return buckets.some((b) => b.p50 !== null)
  }, [buckets, mode])

  const hourlyTickKeys = useMemo(() => {
    if (granularity !== 'hourly' || buckets.length !== 24) return undefined
    return HOURLY_TICK_INDICES.map((idx) => buckets[idx].key)
  }, [buckets, granularity])

  const tokenYAxis = useMemo(() => {
    if (mode !== 'tokens') return null
    const maxTokens = Math.max(0, ...buckets.map((b) => b.total))
    return computeNiceTokenAxis(maxTokens)
  }, [buckets, mode])

  const ttftYAxisTicks = useMemo(() => {
    if (mode !== 'ttft') return undefined
    const maxMs = Math.max(0, ...buckets.map((b) => Math.max(b.p95 ?? 0, b.avg ?? 0, b.p50 ?? 0)))
    const stepSeconds = Math.max(1, Math.ceil(maxMs / 3000))
    return [0, 1, 2, 3].map((idx) => idx * stepSeconds * 1000)
  }, [buckets, mode])

  const canDrill = granularity !== 'hourly'
  const ttftPointRadius = buckets.length > 45 ? 1.8 : 2.8

  const formatXAxisTick = (key: string) => bucketByKey.get(key)?.axisLabel ?? key
  const formatYAxisTick = (value: number) =>
    mode === 'ttft'
      ? `${Math.round(value / 1000)}s`
      : mode === 'calls'
        ? formatInt(value)
        : (tokenYAxis?.format(value) ?? formatInt(value))

  const handleChartClick = (state: {
    activeTooltipIndex?: number | string | null
    activeLabel?: string | number
  }) => {
    if (!canDrill) return
    const index =
      typeof state.activeTooltipIndex === 'number'
        ? state.activeTooltipIndex
        : typeof state.activeTooltipIndex === 'string' && state.activeTooltipIndex !== ''
          ? Number(state.activeTooltipIndex)
          : -1
    const bucket =
      (Number.isInteger(index) && index >= 0 ? buckets[index] : undefined) ??
      (state.activeLabel !== undefined ? bucketByKey.get(String(state.activeLabel)) : undefined)
    if (bucket?.drillable) {
      onDrillRange(bucket.startIdx, bucket.endIdx)
    }
  }

  return (
    <div className="dashboard-trend-block">
      <div className="dashboard-section-head dashboard-trend-head">
        <Tabs
          className="dashboard-trend-tabs"
          value={mode}
          onValueChange={(val) => setMode(val as DashboardTrendMode)}
        >
          <TabsList className="dashboard-trend-tabs-list" variant="line">
            <TabsTrigger className="dashboard-trend-tab" value="tokens">
              Token 趋势
            </TabsTrigger>
            <TabsTrigger className="dashboard-trend-tab" value="ttft">
              TTFT 延迟
            </TabsTrigger>
            <TabsTrigger className="dashboard-trend-tab" value="calls">
              轮次
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {mode === 'ttft' && (
          <div className="dashboard-trend-inline-legend tabular-nums">
            <span className="dashboard-legend-item">
              <i className="dashboard-swatch dashboard-swatch-p50" aria-hidden="true" />
              P50
            </span>
            <span className="dashboard-legend-item">
              <i className="dashboard-swatch dashboard-swatch-avg" aria-hidden="true" />
              平均值
            </span>
            <span className="dashboard-legend-item">
              <i className="dashboard-swatch dashboard-swatch-p95" aria-hidden="true" />
              P95
            </span>
          </div>
        )}
      </div>

      {hasAnyData ? (
        <div className="dashboard-trend-stage" data-drillable={canDrill ? 'true' : 'false'}>
          <ChartContainer
            className="dashboard-trend-chart aspect-auto h-full w-full"
            config={TREND_CHART_CONFIG}
            initialDimension={INITIAL_DIMENSION}
            aria-label="区间趋势图表"
          >
            {mode === 'ttft' ? (
              <LineChart
                accessibilityLayer
                data={buckets}
                margin={CHART_MARGIN}
                onClick={handleChartClick}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis
                  dataKey="key"
                  ticks={hourlyTickKeys}
                  tickFormatter={formatXAxisTick}
                  tickLine={false}
                  axisLine={{ stroke: 'var(--border)' }}
                  tickMargin={6}
                  minTickGap={24}
                  padding={{ left: 12, right: 12 }}
                />
                <YAxis
                  domain={[0, ttftYAxisTicks ? ttftYAxisTicks[ttftYAxisTicks.length - 1] : 3000]}
                  ticks={ttftYAxisTicks}
                  tickFormatter={formatYAxisTick}
                  tickLine={false}
                  axisLine={false}
                  tickMargin={6}
                  width="auto"
                />
                <ChartTooltip
                  cursor={LINE_CURSOR}
                  content={(props) => (
                    <DashboardTrendTooltip
                      active={props.active}
                      label={props.label}
                      payload={props.payload}
                      mode={mode}
                      bucketByKey={bucketByKey}
                    />
                  )}
                />
                <Line
                  dataKey="p95"
                  type="linear"
                  stroke="var(--color-p95)"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  connectNulls={false}
                  isAnimationActive={false}
                  dot={{
                    r: ttftPointRadius,
                    fill: 'var(--background)',
                    stroke: 'var(--color-p95)',
                    strokeWidth: 1.25,
                    strokeDasharray: 'none',
                  }}
                  activeDot={{
                    r: ttftPointRadius + 1.5,
                    fill: 'var(--background)',
                    stroke: 'var(--color-p95)',
                    strokeWidth: 1.5,
                    strokeDasharray: 'none',
                  }}
                />
                <Line
                  dataKey="p50"
                  type="linear"
                  stroke="var(--color-p50)"
                  strokeWidth={1.5}
                  strokeDasharray="2 3"
                  connectNulls={false}
                  isAnimationActive={false}
                  dot={{
                    r: ttftPointRadius,
                    fill: 'var(--background)',
                    stroke: 'var(--color-p50)',
                    strokeWidth: 1.25,
                    strokeDasharray: 'none',
                  }}
                  activeDot={{
                    r: ttftPointRadius + 1.5,
                    fill: 'var(--background)',
                    stroke: 'var(--color-p50)',
                    strokeWidth: 1.5,
                    strokeDasharray: 'none',
                  }}
                />
                <Line
                  dataKey="avg"
                  type="linear"
                  stroke="var(--color-avg)"
                  strokeWidth={2}
                  connectNulls={false}
                  isAnimationActive={false}
                  dot={{
                    r: ttftPointRadius,
                    fill: 'var(--background)',
                    stroke: 'var(--color-avg)',
                    strokeWidth: 1.25,
                    strokeDasharray: 'none',
                  }}
                  activeDot={{
                    r: ttftPointRadius + 1.5,
                    fill: 'var(--background)',
                    stroke: 'var(--color-avg)',
                    strokeWidth: 1.5,
                    strokeDasharray: 'none',
                  }}
                />
              </LineChart>
            ) : (
              <BarChart
                accessibilityLayer
                data={buckets}
                margin={CHART_MARGIN}
                onClick={handleChartClick}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis
                  dataKey="key"
                  ticks={hourlyTickKeys}
                  tickFormatter={formatXAxisTick}
                  tickLine={false}
                  axisLine={{ stroke: 'var(--border)' }}
                  tickMargin={6}
                  minTickGap={24}
                />
                <YAxis
                  domain={
                    tokenYAxis ? [0, tokenYAxis.ticks[tokenYAxis.ticks.length - 1]] : [0, 'auto']
                  }
                  ticks={tokenYAxis?.ticks}
                  allowDecimals={false}
                  tickCount={4}
                  tickFormatter={formatYAxisTick}
                  tickLine={false}
                  axisLine={false}
                  tickMargin={6}
                  width="auto"
                />
                <ChartTooltip
                  cursor={BAR_CURSOR}
                  content={(props) => (
                    <DashboardTrendTooltip
                      active={props.active}
                      label={props.label}
                      payload={props.payload}
                      mode={mode}
                      bucketByKey={bucketByKey}
                    />
                  )}
                />
                {mode === 'tokens' ? (
                  <>
                    <Bar
                      dataKey="cacheRead"
                      stackId="tokens"
                      fill="var(--color-cacheRead)"
                      maxBarSize={24}
                      radius={[1, 1, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="uncachedInput"
                      stackId="tokens"
                      fill="var(--color-uncachedInput)"
                      maxBarSize={24}
                      radius={[1, 1, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="regularOutput"
                      stackId="tokens"
                      fill="var(--color-regularOutput)"
                      maxBarSize={24}
                      radius={[1, 1, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="reasoning"
                      stackId="tokens"
                      fill="var(--color-reasoning)"
                      maxBarSize={24}
                      radius={[1, 1, 0, 0]}
                      isAnimationActive={false}
                    />
                  </>
                ) : (
                  <Bar
                    dataKey="turns"
                    fill="var(--color-turns)"
                    fillOpacity={0.85}
                    maxBarSize={24}
                    radius={[1.5, 1.5, 0, 0]}
                    isAnimationActive={false}
                  />
                )}
              </BarChart>
            )}
          </ChartContainer>
        </div>
      ) : (
        <Empty className="dashboard-trend-stage dashboard-trend-empty">
          <EmptyHeader>
            <EmptyTitle className="text-xs text-muted-foreground">
              {mode === 'ttft' ? '当前区间暂无 TTFT 样本' : '当前区间暂无趋势数据'}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  )
}
