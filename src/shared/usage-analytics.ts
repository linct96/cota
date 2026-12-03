import { z } from 'zod'
import { accountProductSchema } from './accounts'
import type { Result } from './contracts'

export const usageProductSchema = z.enum([...accountProductSchema.options, 'agy'])
export type UsageProduct = z.infer<typeof usageProductSchema>

export const usageRangeSchema = z.enum(['today', '7d', '30d', 'all'])
export type UsageRange = z.infer<typeof usageRangeSchema>

const identifier = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\0\r\n]+$/)
const tokenRateSchema = z.number().finite().nonnegative().max(1_000_000).nullable()
export const reasoningEffortsSchema = z.array(z.string().regex(/^[a-z0-9]{1,32}$/)).max(32)
export const modelPriceKeySchema = z.strictObject({ provider: identifier, model: identifier })
export const modelPriceSchema = modelPriceKeySchema.extend({
  input: tokenRateSchema,
  output: tokenRateSchema,
  cacheRead: tokenRateSchema,
  cacheWrite: tokenRateSchema,
  reasoningEfforts: reasoningEffortsSchema.optional(),
})
export type ModelPrice = z.infer<typeof modelPriceSchema>
export type ModelPriceKey = z.infer<typeof modelPriceKeySchema>

export function createModelPriceLookup(prices: readonly ModelPrice[]) {
  const exact = new Map<string, ModelPrice>()
  const aliases = new Map<string, ModelPrice>()
  for (const price of prices) {
    const key = `${price.provider.toLowerCase()}\0${price.model.toLowerCase()}`
    exact.set(key, price)
    for (const effort of price.reasoningEfforts ?? []) aliases.set(`${key}-${effort}`, price)
  }
  return ({ provider, model }: ModelPriceKey): ModelPrice | undefined => {
    provider = provider.toLowerCase()
    model = model.toLowerCase()
    const key = `${provider}\0${model}`
    const direct = exact.get(key)
    if (direct) return direct

    let author = provider === 'openai-codex' ? 'openai' : provider === 'xai' ? 'x-ai' : provider
    const slash = model.indexOf('/')
    const prefix = model.slice(0, slash)
    if (slash > 0 && (prefix === author || provider === 'openrouter')) {
      author = prefix
      model = model.slice(slash + 1)
    }
    const catalogKey = `${author}\0${model}`
    return exact.get(catalogKey) ?? aliases.get(key) ?? aliases.get(catalogKey)
  }
}

export interface UsageTokens {
  input: number
  output: number
  cacheRead: number | null
  cacheWrite: number | null
  reasoning: number | null
  total: number
}

export interface ModelUsage {
  provider: string
  model: string
  tokens: UsageTokens
  sessionCount: number
  turnCount: number
  estimatedCost: number | null
  unpricedRecords: number
}

export interface UsageAnalytics {
  total: UsageTokens
  estimatedCost: number | null
  unpricedRecords: number
  sessionCount: number
  turnCount: number
  activeDays: number
  models: ModelUsage[]
  trend: { key: string; label: string; total: number }[]
  skippedFiles: number
  skippedRecords: number
}

export interface DashboardTurnSummary {
  turns: number
  // Only turns present on multiple days need an ID for range-wide deduplication.
  sharedTurns: [id: number, count: number][]
}

export interface DashboardModelSlice extends DashboardTurnSummary {
  provider: string
  model: string
  input: number
  output: number
  cacheRead: number | null
  reasoning: number | null
  total: number
  estimatedCost: number | null
  unpricedRecords: number
  ttftMs: number[]
}

export interface DashboardHourSlice {
  hour: number
  input: number
  output: number
  cacheRead: number | null
  reasoning: number | null
  total: number
  turns: number
  ttftMs: number[]
}

export interface DashboardProductDay extends DashboardTurnSummary {
  product: UsageProduct
  input: number
  output: number
  cacheRead: number | null
  reasoning: number | null
  total: number
  estimatedCost: number | null
  unpricedRecords: number
  hourly: DashboardHourSlice[]
  models: DashboardModelSlice[]
  ttftMs: number[]
}

export interface DashboardDay {
  date: string
  products: DashboardProductDay[]
}

export interface UsageDashboard {
  startDate: string
  endDate: string
  days: DashboardDay[]
  skippedFiles: number
  skippedRecords: number
}

export interface UsageAnalyticsAPI {
  clearCache: () => Promise<Result<void>>
  query: (product: UsageProduct, range: UsageRange) => Promise<Result<UsageAnalytics>>
  queryDashboard: () => Promise<Result<UsageDashboard>>
  listPrices: () => Promise<Result<ModelPrice[]>>
  savePrice: (price: ModelPrice, replace: boolean) => Promise<Result<void>>
  deletePrice: (key: ModelPriceKey) => Promise<Result<void>>
  fetchPrices: () => Promise<Result<ModelPrice[]>>
  importPrices: (prices: ModelPrice[]) => Promise<Result<number>>
}
