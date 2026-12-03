import type {
  DashboardTurnSummary,
  UsageDashboard,
  UsageProduct,
} from '../../../../../shared/usage-analytics'

export type DashboardPreset = '1d' | '7d' | '30d' | 'custom'
export type DashboardDimension = 'agent' | 'model'
export type DashboardTrendMode = 'tokens' | 'ttft' | 'calls'

export const DASHBOARD_PRODUCTS: readonly UsageProduct[] = ['codex', 'claude', 'pi', 'grok', 'agy']

export const DASHBOARD_PRODUCT_META: Record<UsageProduct, { name: string }> = {
  codex: { name: 'Codex' },
  claude: { name: 'Claude Code' },
  pi: { name: 'Pi' },
  grok: { name: 'Grok' },
  agy: { name: 'Antigravity' },
}

const integerFormatter = new Intl.NumberFormat('zh-CN')
const compactFormatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

export function formatInt(value: number): string {
  return integerFormatter.format(Math.round(value))
}

export function formatCompact(value: number): string {
  return value < 1000 ? String(Math.round(value)) : compactFormatter.format(value)
}

export function parseLocalDate(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(year, (month || 1) - 1, day || 1, 12, 0, 0)
}

export function formatDotDate(iso: string): string {
  return iso.replace(/-/g, '.')
}

export function formatShortDate(iso: string): string {
  return iso.slice(5).replace('-', '.')
}

export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[idx]
}

export function mean(samples: readonly number[]): number | null {
  return samples.length ? samples.reduce((sum, ms) => sum + ms, 0) / samples.length : null
}

export interface DayAggregate {
  index: number
  date: string
  weekday: number
  input: number
  output: number
  total: number
  cacheRead: number | null
  reasoning: number | null
  turns: number
  ttftMs: number[]
  p50: number | null
  p95: number | null
  topProduct: UsageProduct | null
  topProductTokens: number
}

export interface BreakdownRow {
  key: string
  name: string
  sub: string
  product?: UsageProduct
  input: number
  output: number
  total: number
  cacheRead: number | null
  reasoning: number | null
  estimatedCost: number | null
  unpricedRecords: number
  turns: number
  ttftSamples: number
  ttftAvgMs: number | null
}

export interface HourAggregate {
  hour: number
  input: number
  output: number
  total: number
  cacheRead: number | null
  reasoning: number | null
  turns: number
  ttftMs: number[]
}

export interface RangeAggregate {
  startIdx: number
  endIdx: number
  daysCount: number
  activeDays: number
  input: number
  output: number
  total: number
  cacheRead: number | null
  reasoning: number | null
  estimatedCost: number | null
  unpricedRecords: number
  turns: number
  ttftSamples: number
  ttftAvgMs: number | null
  p50: number | null
  p95: number | null
  hourly: HourAggregate[]
  daily: DayAggregate[]
  previousTotal: number | null
  deltaPercent: number | null
}

export function sumKnown(left: number | null, right: number | null): number | null {
  return left === null || right === null ? null : left + right
}

function takeUniqueTurns(slice: DashboardTurnSummary, seen: Map<number, number>): number {
  let turns = slice.turns
  for (const [id, count] of slice.sharedTurns) {
    const previous = seen.get(id) ?? 0
    turns -= Math.min(previous, count)
    if (count > previous) seen.set(id, count)
  }
  return turns
}

export function buildFilteredDays(
  dashboard: UsageDashboard,
  activeProducts: ReadonlySet<UsageProduct>,
): DayAggregate[] {
  return dashboard.days.map((day, index) => {
    let input = 0
    let output = 0
    let total = 0
    let cacheRead: number | null = 0
    let reasoning: number | null = 0
    let turns = 0
    const ttftMs: number[] = []
    let topProduct: UsageProduct | null = null
    let topProductTokens = 0

    for (const slice of day.products) {
      if (!activeProducts.has(slice.product)) continue
      input += slice.input
      output += slice.output
      total += slice.total
      cacheRead = sumKnown(cacheRead, slice.cacheRead)
      reasoning = sumKnown(reasoning, slice.reasoning)
      turns += slice.turns
      for (const ms of slice.ttftMs) ttftMs.push(ms)
      if (slice.total > topProductTokens) {
        topProductTokens = slice.total
        topProduct = slice.product
      }
    }

    const sortedTtft = ttftMs.slice().sort((a, b) => a - b)
    return {
      index,
      date: day.date,
      weekday: parseLocalDate(day.date).getDay(),
      input,
      output,
      total,
      cacheRead,
      reasoning,
      turns,
      ttftMs: sortedTtft,
      p50: percentile(sortedTtft, 0.5),
      p95: percentile(sortedTtft, 0.95),
      topProduct,
      topProductTokens,
    }
  })
}

export function aggregateDashboardRange(
  dashboard: UsageDashboard,
  filteredDays: DayAggregate[],
  activeProducts: ReadonlySet<UsageProduct>,
  startIdx: number,
  endIdx: number,
): RangeAggregate {
  const maxIdx = Math.max(0, filteredDays.length - 1)
  const safeStart = Math.max(0, Math.min(startIdx, maxIdx))
  const safeEnd = Math.max(safeStart, Math.min(endIdx, maxIdx))

  let input = 0
  let output = 0
  let total = 0
  let cacheRead: number | null = 0
  let reasoning: number | null = 0
  let estimatedCost: number | null = null
  let unpricedRecords = 0
  let turns = 0
  // Restart attribution at the selected date so a turn can count in either subrange.
  const seenTurns = new Map<number, number>()
  let activeDays = 0
  const allTtft: number[] = []
  const hourly: HourAggregate[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    input: 0,
    output: 0,
    total: 0,
    cacheRead: 0,
    reasoning: 0,
    turns: 0,
    ttftMs: [],
  }))
  const daily: DayAggregate[] = []
  const isSingleDay = safeStart === safeEnd

  if (!filteredDays.length || !dashboard.days.length) {
    return {
      startIdx: 0,
      endIdx: 0,
      daysCount: 0,
      activeDays: 0,
      input: 0,
      output: 0,
      total: 0,
      cacheRead: 0,
      reasoning: 0,
      estimatedCost: null,
      unpricedRecords: 0,
      turns: 0,
      ttftSamples: 0,
      ttftAvgMs: null,
      p50: null,
      p95: null,
      hourly,
      daily,
      previousTotal: null,
      deltaPercent: null,
    }
  }

  for (let i = safeStart; i <= safeEnd; i++) {
    const day = filteredDays[i]
    input += day.input
    output += day.output
    total += day.total
    cacheRead = sumKnown(cacheRead, day.cacheRead)
    reasoning = sumKnown(reasoning, day.reasoning)
    let dayTurns = 0
    if (day.total > 0) activeDays++
    for (const ms of day.ttftMs) allTtft.push(ms)

    const rawDay = dashboard.days[i]
    for (const slice of rawDay.products) {
      if (!activeProducts.has(slice.product)) continue
      dayTurns += takeUniqueTurns(slice, seenTurns)
      estimatedCost = addKnownCost(estimatedCost, slice.estimatedCost)
      unpricedRecords += slice.unpricedRecords
      if (isSingleDay) {
        for (const item of slice.hourly) {
          if (item.hour < 0 || item.hour >= 24) continue
          const target = hourly[item.hour]
          target.input += item.input
          target.output += item.output
          target.total += item.total
          target.turns += item.turns
          target.cacheRead = sumKnown(target.cacheRead, item.cacheRead)
          target.reasoning = sumKnown(target.reasoning, item.reasoning)
          for (const ms of item.ttftMs) target.ttftMs.push(ms)
        }
      }
    }
    turns += dayTurns
    daily.push({ ...day, turns: dayTurns })
  }

  allTtft.sort((a, b) => a - b)
  for (const item of hourly) item.ttftMs.sort((a, b) => a - b)

  const daysCount = safeEnd - safeStart + 1
  const prevEnd = safeStart - 1
  const prevStart = prevEnd - daysCount + 1
  let previousTotal: number | null = null
  let deltaPercent: number | null = null

  if (prevStart >= 0 && prevEnd >= prevStart) {
    let prevSum = 0
    for (let i = prevStart; i <= prevEnd; i++) {
      prevSum += filteredDays[i]?.total ?? 0
    }
    previousTotal = prevSum
    if (prevSum > 0) {
      deltaPercent = ((total - prevSum) / prevSum) * 100
    }
  }

  return {
    startIdx: safeStart,
    endIdx: safeEnd,
    daysCount,
    activeDays,
    input,
    output,
    total,
    cacheRead,
    reasoning,
    estimatedCost,
    unpricedRecords,
    turns,
    ttftSamples: allTtft.length,
    ttftAvgMs: mean(allTtft),
    p50: percentile(allTtft, 0.5),
    p95: percentile(allTtft, 0.95),
    hourly,
    daily,
    previousTotal,
    deltaPercent,
  }
}

function addKnownCost(total: number | null, cost: number | null): number | null {
  return typeof cost === 'number' && Number.isFinite(cost) ? (total ?? 0) + cost : total
}

export function buildBreakdownRows(
  dashboard: UsageDashboard,
  activeProducts: ReadonlySet<UsageProduct>,
  startIdx: number,
  endIdx: number,
  dimension: DashboardDimension,
): BreakdownRow[] {
  type Acc = {
    key: string
    name: string
    product?: UsageProduct
    provider?: string
    subs: Set<string>
    input: number
    output: number
    total: number
    cacheRead: number | null
    reasoning: number | null
    estimatedCost: number | null
    unpricedRecords: number
    turns: number
    seenTurns: Map<number, number>
    ttftMs: number[]
  }

  const map = new Map<string, Acc>()
  const maxIdx = Math.max(0, dashboard.days.length - 1)
  const safeStart = Math.max(0, Math.min(startIdx, maxIdx))
  const safeEnd = Math.max(safeStart, Math.min(endIdx, maxIdx))

  if (!dashboard.days.length) return []

  for (let i = safeStart; i <= safeEnd; i++) {
    const day = dashboard.days[i]
    for (const slice of day.products) {
      if (!activeProducts.has(slice.product)) continue
      if (dimension === 'agent') {
        const key = slice.product
        let entry = map.get(key)
        if (!entry) {
          entry = {
            key,
            name: DASHBOARD_PRODUCT_META[slice.product].name,
            product: slice.product,
            subs: new Set(),
            input: 0,
            output: 0,
            total: 0,
            cacheRead: 0,
            reasoning: 0,
            estimatedCost: null,
            unpricedRecords: 0,
            turns: 0,
            seenTurns: new Map(),
            ttftMs: [],
          }
          map.set(key, entry)
        }
        entry.input += slice.input
        entry.output += slice.output
        entry.total += slice.total
        entry.estimatedCost = addKnownCost(entry.estimatedCost, slice.estimatedCost)
        entry.unpricedRecords += slice.unpricedRecords
        entry.turns += takeUniqueTurns(slice, entry.seenTurns)
        entry.cacheRead = sumKnown(entry.cacheRead, slice.cacheRead)
        entry.reasoning = sumKnown(entry.reasoning, slice.reasoning)
        for (const ms of slice.ttftMs) entry.ttftMs.push(ms)
        for (const model of slice.models) {
          if (model.model) entry.subs.add(model.model)
        }
      } else {
        for (const model of slice.models) {
          const modelName = model.model || '未知模型'
          const key = JSON.stringify([model.provider, modelName.toLowerCase()])
          let entry = map.get(key)
          if (!entry) {
            entry = {
              key,
              name: modelName,
              provider: model.provider,
              subs: new Set(),
              input: 0,
              output: 0,
              total: 0,
              cacheRead: 0,
              reasoning: 0,
              estimatedCost: null,
              unpricedRecords: 0,
              turns: 0,
              seenTurns: new Map(),
              ttftMs: [],
            }
            map.set(key, entry)
          }
          entry.input += model.input
          entry.output += model.output
          entry.total += model.total
          entry.estimatedCost = addKnownCost(entry.estimatedCost, model.estimatedCost)
          entry.unpricedRecords += model.unpricedRecords
          entry.turns += takeUniqueTurns(model, entry.seenTurns)
          entry.cacheRead = sumKnown(entry.cacheRead, model.cacheRead)
          entry.reasoning = sumKnown(entry.reasoning, model.reasoning)
          for (const ms of model.ttftMs) entry.ttftMs.push(ms)
          entry.subs.add(DASHBOARD_PRODUCT_META[slice.product].name)
        }
      }
    }
  }

  return [...map.values()]
    .filter(
      (entry) =>
        entry.total > 0 ||
        entry.turns > 0 ||
        entry.ttftMs.length > 0 ||
        entry.estimatedCost !== null,
    )
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .map((entry) => {
      const subsList = [...entry.subs]
      const subText =
        subsList.length > 2
          ? `${subsList.slice(0, 2).join('、')} 等 ${subsList.length} 项`
          : subsList.join('、')
      return {
        key: entry.key,
        name: entry.name,
        sub: entry.provider ? `${entry.provider} · ${subText}` : subText,
        product: entry.product,
        input: entry.input,
        output: entry.output,
        total: entry.total,
        cacheRead: entry.cacheRead,
        reasoning: entry.reasoning,
        estimatedCost: entry.estimatedCost,
        unpricedRecords: entry.unpricedRecords,
        turns: entry.turns,
        ttftSamples: entry.ttftMs.length,
        ttftAvgMs: mean(entry.ttftMs),
      }
    })
}

export function resolveCustomBounds(
  days: readonly { date: string }[],
  startDate: string,
  endDate: string,
): { startIdx: number; endIdx: number } | null {
  const startIdx = days.findIndex(({ date }) => date >= startDate)
  if (startIdx < 0 || days[startIdx].date > endDate) return null
  const afterEnd = days.findIndex(({ date }) => date > endDate)
  return { startIdx, endIdx: (afterEnd < 0 ? days.length : afterEnd) - 1 }
}

export function resolvePresetBounds(
  preset: Exclude<DashboardPreset, 'custom'>,
  days: { date: string }[],
): { startIdx: number; endIdx: number } {
  const last = Math.max(0, days.length - 1)
  if (preset === '1d') return { startIdx: last, endIdx: last }
  if (preset === '7d') return { startIdx: Math.max(0, last - 6), endIdx: last }
  return { startIdx: Math.max(0, last - 29), endIdx: last }
}
