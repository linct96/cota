import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { usageProductSchema, usageRangeSchema } from '../../shared/usage-analytics'
import type {
  UsageAnalytics,
  UsageDashboard,
  UsageProduct,
  UsageRange,
} from '../../shared/usage-analytics'
import type { Result } from '../../shared/contracts'
import type { ModelPrices } from './pricing'

const ALL_USAGE_PRODUCTS: UsageProduct[] = ['agy', 'claude', 'codex', 'grok', 'pi']

export function sessionRoots(product: UsageProduct, home = homedir(), env = process.env): string[] {
  const directory = (value: string | undefined, fallback: string) => {
    if (!value) return fallback
    if (value === '~') return home
    if (/^~[\\/]/.test(value)) return join(home, value.slice(2))
    return isAbsolute(value) ? value : resolve(value)
  }
  switch (product) {
    case 'agy':
      return [
        join(home, '.gemini', 'antigravity-cli', 'brain'),
        join(home, '.gemini', 'antigravity', 'brain'),
      ]
    case 'codex': {
      const root = directory(env.CODEX_HOME, join(home, '.codex'))
      return [join(root, 'sessions'), join(root, 'archived_sessions')]
    }
    case 'claude':
      return [join(directory(env.CLAUDE_CONFIG_DIR, join(home, '.claude')), 'projects')]
    case 'pi':
      return [join(directory(env.PI_CODING_AGENT_DIR, join(home, '.pi', 'agent')), 'sessions')]
    case 'grok':
      return [join(directory(env.GROK_HOME, join(home, '.grok')), 'sessions')]
  }
}

export class UsageAnalyticsService {
  private generation = 0
  private dashboardGeneration = 0
  private cancel?: () => void
  private cancelDashboard?: () => void
  private queries = new Set<Promise<unknown>>()
  private clearing?: Promise<void>
  private disposed = false

  constructor(
    private readonly prices: ModelPrices,
    private readonly cacheDirectory: string,
  ) {}

  async query(productInput: unknown, rangeInput: unknown): Promise<UsageAnalytics> {
    const product = usageProductSchema.parse(productInput)
    const range = usageRangeSchema.parse(rangeInput)
    while (this.clearing) await this.clearing.catch(() => {})
    if (this.disposed) throw new Error('统计已取消。')
    const query = this.runQuery(product, range)
    this.queries.add(query)
    try {
      return await query
    } finally {
      this.queries.delete(query)
    }
  }

  async queryDashboard(): Promise<UsageDashboard> {
    while (this.clearing) await this.clearing.catch(() => {})
    if (this.disposed) throw new Error('统计已取消。')
    const query = this.runDashboardQuery()
    this.queries.add(query)
    try {
      return await query
    } finally {
      this.queries.delete(query)
    }
  }

  clearCache(): Promise<void> {
    if (this.clearing) return this.clearing
    this.clearing = (async () => {
      try {
        await Promise.allSettled(this.queries)
        await rm(this.cacheDirectory, { recursive: true, force: true })
      } catch {
        throw new Error('无法清除统计分析缓存，请检查目录权限后重试。')
      } finally {
        this.clearing = undefined
      }
    })()
    return this.clearing
  }

  private async runQuery(product: UsageProduct, range: UsageRange): Promise<UsageAnalytics> {
    const generation = ++this.generation
    this.cancel?.()
    const prices = await this.prices.list()
    if (generation !== this.generation) throw new Error('统计已取消。')
    return this.spawnWorker<UsageAnalytics>(
      {
        product,
        range,
        roots: sessionRoots(product),
        prices,
        cachePath: join(this.cacheDirectory, `${product}.json`),
      },
      (cancel) => {
        this.cancel = cancel
      },
      (cancel) => {
        if (this.cancel === cancel) this.cancel = undefined
      },
    )
  }

  private async runDashboardQuery(): Promise<UsageDashboard> {
    const generation = ++this.dashboardGeneration
    this.cancelDashboard?.()
    const prices = await this.prices.list()
    if (generation !== this.dashboardGeneration) throw new Error('统计已取消。')
    return this.spawnWorker<UsageDashboard>(
      {
        kind: 'dashboard',
        prices,
        sources: ALL_USAGE_PRODUCTS.map((product) => ({
          product,
          roots: sessionRoots(product),
          cachePath: join(this.cacheDirectory, `${product}.json`),
        })),
      },
      (cancel) => {
        this.cancelDashboard = cancel
      },
      (cancel) => {
        if (this.cancelDashboard === cancel) this.cancelDashboard = undefined
      },
    )
  }

  private spawnWorker<T extends UsageAnalytics | UsageDashboard>(
    workerData: unknown,
    setCancel: (cancel: () => void) => void,
    clearCancel: (cancel: () => void) => void,
  ): Promise<T> {
    return new Promise((resolveQuery, reject) => {
      const directory = __dirname.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
      const worker = new Worker(join(directory, 'analytics-worker.js'), { workerData })
      let finished = false
      const finish = (error?: Error, value?: T) => {
        if (finished) return
        finished = true
        clearCancel(cancel)
        worker.removeAllListeners()
        // Cache clearing must wait for cancelled workers to stop writing too.
        void worker.terminate().then(
          () => {
            if (error) reject(error)
            else resolveQuery(value!)
          },
          () => reject(error ?? new Error('无法结束统计任务，请重试。')),
        )
      }
      const cancel = () => finish(new Error('统计已取消。'))
      setCancel(cancel)
      worker.once('message', (result: Result<T>) => {
        if (result.ok) {
          const { skippedFiles, skippedRecords } = result.value
          if (skippedFiles || skippedRecords) {
            console.warn('[usage-analytics] 部分记录未统计', { skippedFiles, skippedRecords })
          }
          finish(undefined, result.value)
        } else finish(new Error(result.error))
      })
      worker.once('error', (error) =>
        finish(error instanceof Error ? error : new Error('统计任务失败，请重试。')),
      )
      worker.once('exit', () => finish(new Error('统计任务已结束，请重试。')))
    })
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    this.dashboardGeneration++
    this.cancel?.()
    this.cancelDashboard?.()
  }
}
