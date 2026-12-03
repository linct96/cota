import { parentPort, workerData } from 'node:worker_threads'
import type { ModelPrice, UsageProduct, UsageRange } from '../../shared/usage-analytics'
import { aggregateDashboard, aggregateUsage } from './aggregate'
import { scanSessions } from './sessions'

type ProductQueryInput = {
  kind?: 'product'
  product: UsageProduct
  range: UsageRange
  roots: string[]
  prices: ModelPrice[]
  cachePath: string
}

type DashboardQueryInput = {
  kind: 'dashboard'
  prices: ModelPrice[]
  sources: { product: UsageProduct; roots: string[]; cachePath: string }[]
}

const input = workerData as ProductQueryInput | DashboardQueryInput

const task =
  input.kind === 'dashboard'
    ? Promise.all(
        input.sources.map(async (source) => ({
          product: source.product,
          scan: await scanSessions(source.product, source.roots, source.cachePath),
        })),
      ).then((scans) => aggregateDashboard(scans, input.prices))
    : scanSessions(input.product, input.roots, input.cachePath).then((scan) =>
        aggregateUsage(scan, input.range, input.prices),
      )

void task.then(
  (value) => parentPort?.postMessage({ ok: true, value }),
  (error: unknown) =>
    parentPort?.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : '无法读取统计数据。',
    }),
)
