import { createModelPriceLookup } from '../../shared/usage-analytics'
import type {
  DashboardDay,
  DashboardHourSlice,
  DashboardModelSlice,
  DashboardProductDay,
  DashboardTurnSummary,
  ModelPrice,
  ModelUsage,
  UsageAnalytics,
  UsageDashboard,
  UsageProduct,
  UsageRange,
  UsageTokens,
} from '../../shared/usage-analytics'
import type { SessionScan, UsagePart, UsageRecord } from './sessions'

const emptyTokens = (): UsageTokens => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  total: 0,
})
const pad = (value: number) => String(value).padStart(2, '0')
const dayKey = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const monthKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}`
const providerKey = (value: string) =>
  value.toLowerCase() === 'openai-codex' ? 'openai' : value.toLowerCase()
const priceKey = (provider: string, model: string) =>
  `${providerKey(provider)}\0${model.toLowerCase()}`

function addTokens(total: UsageTokens, next: UsageTokens): void {
  total.input += next.input
  total.output += next.output
  total.total += next.total
  for (const field of ['cacheRead', 'cacheWrite', 'reasoning'] as const)
    total[field] = total[field] === null || next[field] === null ? null : total[field] + next[field]
}

function estimateCost(
  part: UsagePart,
  lookup: ReturnType<typeof createModelPriceLookup>,
): number | null {
  if (part.cost !== null) return part.cost
  if (!part.provider || !part.model) return null
  const price = lookup(part)
  if (!price) return null
  const { input, output, cacheRead, cacheWrite } = part.tokens
  if (input && (cacheRead === null || cacheWrite === null)) return null
  const fresh = input - (cacheRead ?? 0) - (cacheWrite ?? 0)
  const components = [
    [fresh, price.input],
    [output, price.output],
    [cacheRead ?? 0, price.cacheRead],
    [cacheWrite ?? 0, price.cacheWrite],
  ] as const
  let total = 0
  for (const [amount, rate] of components) {
    if (!amount) continue
    if (rate === null) return null
    total += (amount * rate) / 1_000_000
  }
  return total
}

type Accumulator = {
  tokens: UsageTokens
  sessions: Set<string>
  turns: Map<string, number>
  cost: number
  pricedRecords: number
  unpricedRecords: number
}
const accumulator = (): Accumulator => ({
  tokens: emptyTokens(),
  sessions: new Set(),
  turns: new Map(),
  cost: 0,
  pricedRecords: 0,
  unpricedRecords: 0,
})
const addTurn = (turns: Map<string, number>, record: UsageRecord, count: number) => {
  const key = JSON.stringify([record.session, record.turn])
  turns.set(key, Math.max(turns.get(key) ?? 0, count))
  return key
}
const turnCount = (turns: Map<string, number>) =>
  [...turns.values()].reduce((sum, value) => sum + value, 0)

export function aggregateUsage(
  scan: SessionScan,
  range: UsageRange,
  prices: ModelPrice[],
  now = new Date(),
): UsageAnalytics {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const tomorrow = new Date(today)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const start = new Date(today)
  if (range === '7d') start.setDate(start.getDate() - 6)
  if (range === '30d') start.setDate(start.getDate() - 29)
  const lookup = createModelPriceLookup(prices)
  const total = accumulator()
  const models = new Map<string, { provider: string; model: string; value: Accumulator }>()
  const trend = new Map<string, number>()
  const days = new Set<string>()
  for (const record of scan.records) {
    const date = new Date(record.timestamp)
    if (date >= tomorrow || (range !== 'all' && date < start)) continue
    addTokens(total.tokens, record.tokens)
    total.sessions.add(record.session)
    addTurn(total.turns, record, record.turns)
    days.add(dayKey(date))
    const bucket =
      range === 'today'
        ? `${dayKey(date)}T${pad(date.getHours())}`
        : range === 'all'
          ? monthKey(date)
          : dayKey(date)
    trend.set(bucket, (trend.get(bucket) ?? 0) + record.tokens.total)
    for (const part of record.parts) {
      const provider = providerKey(part.provider)
      const model = part.model || '未知模型'
      const key = priceKey(provider, model)
      let entry = models.get(key)
      if (!entry) {
        entry = { provider, model, value: accumulator() }
        models.set(key, entry)
      }
      const value = entry.value
      addTokens(value.tokens, part.tokens)
      value.sessions.add(record.session)
      addTurn(value.turns, record, part.turns)
      const cost = estimateCost(part, lookup)
      if (cost === null) {
        if (part.tokens.total) {
          value.unpricedRecords++
          total.unpricedRecords++
        }
      } else {
        value.cost += cost
        value.pricedRecords++
        total.cost += cost
        total.pricedRecords++
      }
    }
  }
  const resultModels: ModelUsage[] = [...models.values()]
    .map(({ provider, model, value }) => ({
      provider,
      model,
      tokens: value.tokens,
      sessionCount: value.sessions.size,
      turnCount: turnCount(value.turns),
      estimatedCost: value.pricedRecords ? value.cost : null,
      unpricedRecords: value.unpricedRecords,
    }))
    .sort((a, b) => b.tokens.total - a.tokens.total || a.model.localeCompare(b.model))
  const buckets: UsageAnalytics['trend'] = []
  if (range === 'today') {
    for (let hour = 0; hour < 24; hour++) {
      const key = `${dayKey(today)}T${pad(hour)}`
      buckets.push({ key, label: `${pad(hour)}:00`, total: trend.get(key) ?? 0 })
    }
  } else if (range === '7d' || range === '30d') {
    for (const date = new Date(start); date <= today; date.setDate(date.getDate() + 1)) {
      const key = dayKey(date)
      buckets.push({ key, label: key.slice(5), total: trend.get(key) ?? 0 })
    }
  } else {
    const first = [...trend.keys()].sort()[0]
    if (first) {
      const [year, month] = first.split('-').map(Number)
      const date = new Date(year, month - 1, 1)
      const last = new Date(today.getFullYear(), today.getMonth(), 1)
      while (date <= last && buckets.length < 10000) {
        const key = monthKey(date)
        buckets.push({ key, label: key, total: trend.get(key) ?? 0 })
        date.setMonth(date.getMonth() + 1)
      }
      if (date <= last) throw new Error('统计时间范围过大。')
    }
  }
  return {
    total: total.tokens,
    estimatedCost: total.pricedRecords ? total.cost : null,
    unpricedRecords: total.unpricedRecords,
    sessionCount: total.sessions.size,
    turnCount: turnCount(total.turns),
    activeDays: days.size,
    models: resultModels,
    trend: buckets,
    skippedFiles: scan.skippedFiles,
    skippedRecords: scan.skippedRecords,
  }
}

const dashboardAccumulator = () => ({
  tokens: emptyTokens(),
  turns: new Map<string, number>(),
  ttftMs: [] as number[],
})
type DashboardAccumulator = ReturnType<typeof dashboardAccumulator>
type DashboardCosts = Pick<DashboardModelSlice, 'estimatedCost' | 'unpricedRecords'>

function addDashboardCost(target: DashboardCosts, cost: number | null, totalTokens: number) {
  if (cost !== null) target.estimatedCost = (target.estimatedCost ?? 0) + cost
  else if (totalTokens) target.unpricedRecords++
}

function summarizeTurns(
  turns: Map<string, number>,
  sharedIds: Map<string, number>,
): DashboardTurnSummary {
  let total = 0
  const sharedTurns: DashboardTurnSummary['sharedTurns'] = []
  for (const [key, count] of turns) {
    total += count
    const id = sharedIds.get(key)
    if (id !== undefined && count > 0) sharedTurns.push([id, count])
  }
  return { turns: total, sharedTurns }
}

function dashboardTokens({ input, output, total, cacheRead, reasoning }: UsageTokens) {
  return { input, output, total, cacheRead, reasoning }
}

export function aggregateDashboard(
  scans: { product: UsageProduct; scan: SessionScan }[],
  prices: ModelPrice[],
  now = new Date(),
): UsageDashboard {
  const lookup = createModelPriceLookup(prices)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const tomorrow = new Date(today)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const start = new Date(today)
  start.setDate(start.getDate() - 363)

  type ModelBucket = DashboardCosts & {
    provider: string
    model: string
    totals: DashboardAccumulator
  }
  type DayProductBucket = DashboardCosts & {
    totals: DashboardAccumulator
    hourly: (DashboardAccumulator | undefined)[]
    models: Map<string, ModelBucket>
  }

  const byDate = new Map<string, Map<UsageProduct, DayProductBucket>>()
  const sharedTurnIds = new Map<UsageProduct, Map<string, number>>()
  let nextTurnId = 0
  let skippedFiles = 0
  let skippedRecords = 0

  const dayBucket = (key: string, product: UsageProduct) => {
    let dayProducts = byDate.get(key)
    if (!dayProducts) {
      dayProducts = new Map()
      byDate.set(key, dayProducts)
    }
    let bucket = dayProducts.get(product)
    if (!bucket) {
      bucket = {
        totals: dashboardAccumulator(),
        estimatedCost: null,
        unpricedRecords: 0,
        hourly: Array.from({ length: 24 }, () => undefined),
        models: new Map(),
      }
      dayProducts.set(product, bucket)
    }
    return bucket
  }

  const modelBucket = (bucket: DayProductBucket, rawProvider: string, rawModel: string) => {
    const provider = providerKey(rawProvider)
    const model = rawModel || '未知模型'
    const key = priceKey(provider, model)
    let entry = bucket.models.get(key)
    if (!entry) {
      entry = {
        provider,
        model,
        totals: dashboardAccumulator(),
        estimatedCost: null,
        unpricedRecords: 0,
      }
      bucket.models.set(key, entry)
    }
    return entry
  }

  for (const { product, scan } of scans) {
    skippedFiles += scan.skippedFiles
    skippedRecords += scan.skippedRecords
    const firstTurnDay = new Map<string, string>()
    const sharedIds = new Map<string, number>()
    sharedTurnIds.set(product, sharedIds)
    for (const record of scan.records) {
      const date = new Date(record.timestamp)
      if (date < start || date >= tomorrow) continue
      const key = dayKey(date)
      const bucket = dayBucket(key, product)
      addTokens(bucket.totals.tokens, record.tokens)
      const turnKey = addTurn(bucket.totals.turns, record, record.turns)
      const firstDay = firstTurnDay.get(turnKey)
      if (firstDay === undefined) firstTurnDay.set(turnKey, key)
      else if (firstDay !== key && !sharedIds.has(turnKey)) sharedIds.set(turnKey, nextTurnId++)
      const hour = date.getHours()
      const hourBucket = (bucket.hourly[hour] ??= dashboardAccumulator())
      addTokens(hourBucket.tokens, record.tokens)
      addTurn(hourBucket.turns, record, record.turns)

      for (const part of record.parts) {
        const cost = estimateCost(part, lookup)
        const model = modelBucket(bucket, part.provider, part.model)
        addDashboardCost(bucket, cost, part.tokens.total)
        addDashboardCost(model, cost, part.tokens.total)
        addTokens(model.totals.tokens, part.tokens)
        addTurn(model.totals.turns, record, part.turns)
      }
    }
    for (const sample of scan.ttftSamples) {
      const date = new Date(sample.timestamp)
      if (date < start || date >= tomorrow) continue
      const bucket = dayBucket(dayKey(date), product)
      const hourBucket = (bucket.hourly[date.getHours()] ??= dashboardAccumulator())
      bucket.totals.ttftMs.push(sample.ms)
      hourBucket.ttftMs.push(sample.ms)
      modelBucket(bucket, sample.provider, sample.model).totals.ttftMs.push(sample.ms)
    }
  }

  const days: DashboardDay[] = []
  for (const cursor = new Date(start); cursor <= today; cursor.setDate(cursor.getDate() + 1)) {
    const key = dayKey(cursor)
    const dayProducts = byDate.get(key)
    const products: DashboardProductDay[] = []
    if (dayProducts) {
      for (const [product, bucket] of dayProducts) {
        const sharedIds = sharedTurnIds.get(product)!
        const models: DashboardModelSlice[] = [...bucket.models.values()]
          .map(({ provider, model, totals, estimatedCost, unpricedRecords }) => ({
            provider,
            model,
            estimatedCost,
            unpricedRecords,
            ...dashboardTokens(totals.tokens),
            ...summarizeTurns(totals.turns, sharedIds),
            ttftMs: totals.ttftMs,
          }))
          .sort((a, b) => b.total - a.total || a.model.localeCompare(b.model))
        const hourly: DashboardHourSlice[] = []
        // Count a turn in its first hour; later hours only receive increases to its count.
        const counted = new Map<string, number>()
        for (let hour = 0; hour < 24; hour++) {
          const hourBucket = bucket.hourly[hour]
          if (!hourBucket) continue
          let turns = 0
          for (const [turnKey, count] of hourBucket.turns) {
            const seen = counted.get(turnKey) ?? 0
            if (count <= seen) continue
            counted.set(turnKey, count)
            turns += count - seen
          }
          hourly.push({
            hour,
            ...dashboardTokens(hourBucket.tokens),
            turns,
            ttftMs: hourBucket.ttftMs,
          })
        }
        products.push({
          product,
          ...dashboardTokens(bucket.totals.tokens),
          ...summarizeTurns(bucket.totals.turns, sharedIds),
          estimatedCost: bucket.estimatedCost,
          unpricedRecords: bucket.unpricedRecords,
          hourly,
          models,
          ttftMs: bucket.totals.ttftMs,
        })
      }
    }
    days.push({ date: key, products })
  }

  return {
    startDate: dayKey(start),
    endDate: dayKey(today),
    days,
    skippedFiles,
    skippedRecords,
  }
}
