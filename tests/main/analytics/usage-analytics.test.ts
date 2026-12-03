import * as fs from 'node:fs'
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'
import { zstdCompressSync } from 'node:zlib'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aggregateDashboard, aggregateUsage } from '../../../src/main/analytics/aggregate'
import { ModelPrices, fetchModelPrices } from '../../../src/main/analytics/pricing'
import { scanSessions } from '../../../src/main/analytics/sessions'
import type { UsageRecord } from '../../../src/main/analytics/sessions'
import * as sessionCache from '../../../src/main/analytics/session-cache'
import { UsageAnalyticsService, sessionRoots } from '../../../src/main/analytics/service'
import {
  aggregateDashboardRange,
  buildBreakdownRows,
  buildFilteredDays,
  resolveCustomBounds,
  resolvePresetBounds,
} from '../../../src/renderer/src/features/agents/dashboard/dashboard-aggregation'
import type { ModelPrice, UsageProduct } from '../../../src/shared/usage-analytics'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) }
})

vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    Worker: vi.fn(
      class extends EventEmitter {
        terminate = vi.fn(() => Promise.resolve(0))
      },
    ),
  }
})

let root: string
const now = new Date(2025, 0, 10, 12)
const timestamp = new Date(2025, 0, 10, 10).toISOString()
const price: ModelPrice = {
  provider: 'openai',
  model: 'model-a',
  input: 2,
  output: 10,
  cacheRead: 0.2,
  cacheWrite: 2.5,
}

async function jsonl(path: string, rows: unknown[], tail = '') {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n${tail}`)
}

async function cachedScan(product: UsageProduct, roots: string[]) {
  const expected = await scanSessions(product, roots)
  const cache = join(root, 'cache', `${product}.json`)
  expect(await scanSessions(product, roots, cache)).toEqual(expected)
  const read = vi.mocked(fs.createReadStream).mockClear()
  expect(await scanSessions(product, roots, cache)).toEqual(expected)
  expect(read).not.toHaveBeenCalled()
  return expected
}

beforeEach(async () => {
  vi.mocked(Worker).mockClear()
  root = await mkdtemp(join(tmpdir(), 'cota-analytics-'))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('local usage analytics', () => {
  it('counts unique Antigravity responses across CLI and desktop, including cached input', async () => {
    const cli = join(root, '.gemini', 'antigravity-cli', 'brain')
    const desktop = join(root, '.gemini', 'antigravity', 'brain')
    const roots = sessionRoots('agy', root)
    expect(roots).toEqual([cli, desktop])
    const response = {
      type: 'PLANNER_RESPONSE',
      created_at: timestamp,
      step_index: 0,
      model: 'gemini-example',
      input_tokens: 2,
      cache_read_tokens: 20,
      output_tokens: 3,
    }
    const logs = (source: string, id: string) =>
      join(source, id, '.system_generated', 'logs', 'transcript.jsonl')
    await jsonl(logs(cli, 'first'), [
      response,
      response,
      { type: 'USER_INPUT' },
      { ...response, step_index: 1, output_tokens: -1 },
    ])
    await jsonl(logs(cli, 'shared'), [response])
    await jsonl(logs(desktop, 'shared'), [response])
    await jsonl(logs(desktop, 'second'), [response])
    await jsonl(join(cli, 'first', 'artifacts', 'logs', 'transcript.jsonl'), [response])
    const scan = await cachedScan('agy', roots)
    expect(scan.skippedRecords).toBe(1)
    expect(scan.records.map((r) => r.session).sort()).toEqual(['first', 'second', 'shared'])
    expect(aggregateUsage(scan, 'all', [], now)).toMatchObject({
      total: { input: 66, cacheRead: 60, output: 9, total: 75 },
      sessionCount: 3,
      turnCount: 3,
      estimatedCost: null,
      models: [{ provider: 'google', model: response.model }],
    })
  })

  it('deduplicates Codex usage and TTFT across active sessions, compressed archives and cache', async () => {
    const snapshot = (input: number, output: number, cached: number, reasoning: number) => ({
      type: 'event_msg',
      timestamp,
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: input,
            output_tokens: output,
            cached_input_tokens: cached,
            reasoning_output_tokens: reasoning,
          },
        },
      },
    })
    const context = (turn: string, provider?: string) => ({
      type: 'turn_context',
      payload: { model: 'model-a', turn_id: turn, model_provider: provider },
    })
    const complete = (turn: string, ms: number | null, hour = 10) => ({
      type: 'event_msg',
      timestamp: new Date(2025, 0, 10, hour).toISOString(),
      payload: { type: 'task_complete', turn_id: turn, time_to_first_token_ms: ms },
    })
    const rows = [
      { type: 'session_meta', payload: { id: 'session', model_provider: 'openai' } },
      context('turn'),
      snapshot(100, 10, 20, 3),
      snapshot(100, 10, 20, 3),
      snapshot(160, 20, 40, 4),
      complete('turn', 1200),
    ]
    await jsonl(join(root, 'sessions', 'one.jsonl'), rows, '{incomplete')
    const archiveDir = join(root, 'archived_sessions')
    await mkdir(archiveDir)
    const archived = [
      ...rows,
      context('relay', 'relay'),
      context('second'),
      complete('relay', 900, 8),
      complete('second', 3400),
      complete('unmatched', 1),
      context('invalid'),
      complete('invalid', null),
      complete('invalid', -1),
    ]
    await writeFile(
      join(archiveDir, 'one.jsonl.zst'),
      zstdCompressSync(Buffer.from(archived.map((row) => JSON.stringify(row)).join('\n'))),
    )
    const scan = await cachedScan('codex', [join(root, 'sessions'), archiveDir])
    const result = aggregateUsage(scan, 'today', [price], now)
    expect(result.total).toEqual({
      input: 160,
      output: 20,
      cacheRead: 40,
      cacheWrite: 0,
      reasoning: 4,
      total: 180,
    })
    expect(result.sessionCount).toBe(1)
    expect(result.turnCount).toBe(1)
    expect(result.skippedRecords).toBe(1)
    expect(result.unpricedRecords).toBe(0)
    expect(result.estimatedCost).toBeCloseTo((120 * 2 + 20 * 10 + 40 * 0.2) / 1_000_000)
    expect(result.trend[10].total).toBe(180)

    const dashboard = aggregateDashboard([{ product: 'codex', scan }], [price], now)
    const products = new Set<UsageProduct>(['codex'])
    const days = buildFilteredDays(dashboard, products)
    const end = days.length - 1
    const range = aggregateDashboardRange(dashboard, days, products, end, end)
    expect(range).toMatchObject({ ttftSamples: 3, p50: 1200, p95: 3400, turns: 1 })
    expect(range.ttftAvgMs).toBeCloseTo(5500 / 3)
    expect(range.hourly[8].ttftMs).toEqual([900])
    expect(range.hourly[10].ttftMs).toEqual([1200, 3400])
    expect(buildBreakdownRows(dashboard, products, end, end, 'agent')).toMatchObject([
      { ttftSamples: 3, ttftAvgMs: 5500 / 3 },
    ])
    expect(buildBreakdownRows(dashboard, products, end, end, 'model')).toMatchObject([
      { sub: 'openai · Codex', ttftSamples: 2, ttftAvgMs: 2300 },
      { sub: 'relay · Codex', ttftSamples: 1, ttftAvgMs: 900 },
    ])
    const withoutCodex = new Set<UsageProduct>(['pi'])
    const filtered = buildFilteredDays(dashboard, withoutCodex)
    expect(filtered[end].p50).toBeNull()
    expect(
      aggregateDashboardRange(dashboard, filtered, withoutCodex, end, end).ttftAvgMs,
    ).toBeNull()
    expect(buildBreakdownRows(dashboard, withoutCodex, end, end, 'model')).toEqual([])

    const noAgents = new Set<UsageProduct>()
    const emptyDays = buildFilteredDays(dashboard, noAgents)
    expect(aggregateDashboardRange(dashboard, emptyDays, noAgents, end, end)).toMatchObject({
      total: 0,
      turns: 0,
      ttftSamples: 0,
    })
    expect(buildBreakdownRows(dashboard, noAgents, end, end, 'agent')).toEqual([])
  })

  it('recovers a Codex counter reset only when the last request corroborates it', async () => {
    const usage = (input: number, output: number) => ({
      input_tokens: input,
      output_tokens: output,
      cached_input_tokens: 0,
      reasoning_output_tokens: 0,
    })
    const snapshot = (total: ReturnType<typeof usage>, last = total) => ({
      type: 'event_msg',
      timestamp,
      payload: {
        type: 'token_count',
        info: { total_token_usage: total, last_token_usage: last },
      },
    })
    const context = (turn_id: string) => ({
      type: 'turn_context',
      payload: { turn_id, model: 'model-a' },
    })
    await jsonl(join(root, 'one.jsonl'), [
      context('first'),
      snapshot(usage(100, 10)),
      context('second'),
      snapshot(usage(40, 4)),
      snapshot(usage(60, 6), usage(20, 2)),
      context('third'),
      snapshot(usage(30, 3), usage(10, 1)),
    ])
    const scan = await cachedScan('codex', [root])
    expect(scan.records.map(({ tokens }) => tokens.total)).toEqual([110, 44, 22])
    expect(scan.skippedRecords).toBe(1)

    // 同一回合内重置且快照与重置前一致时，既保留两次真实增量，又与归档副本去重
    const sameTurnRows = [
      { type: 'session_meta', payload: { id: 'same-turn-reset', model_provider: 'openai' } },
      context('same'),
      snapshot(usage(10, 0)),
      snapshot(usage(30, 0), usage(20, 0)),
      snapshot(usage(10, 0)),
    ]
    const activeDir = join(root, 'same-turn-sessions')
    const archiveDir = join(root, 'same-turn-archived')
    await jsonl(join(activeDir, 'same.jsonl'), sameTurnRows)
    await mkdir(archiveDir, { recursive: true })
    await writeFile(
      join(archiveDir, 'same.jsonl.zst'),
      zstdCompressSync(Buffer.from(sameTurnRows.map((row) => JSON.stringify(row)).join('\n'))),
    )
    const sameTurnScan = await cachedScan('codex', [activeDir, archiveDir])
    expect(sameTurnScan.records.map(({ tokens }) => tokens.input)).toEqual([10, 20, 10])
    expect(aggregateUsage(sameTurnScan, 'today', [price], now).total.input).toBe(40)
    expect(sameTurnScan.skippedRecords).toBe(0)
  })

  it('keeps the final Claude message usage and counts cache as input once', async () => {
    const row = (fresh: number, output: number) => ({
      type: 'assistant',
      timestamp,
      sessionId: 'claude-session',
      message: {
        id: 'message',
        model: 'claude-a',
        usage: {
          input_tokens: fresh,
          output_tokens: output,
          cache_read_input_tokens: 80,
          cache_creation_input_tokens: 10,
        },
        content: 'private content',
      },
    })
    await jsonl(join(root, 'projects', 'project', 'session.jsonl'), [row(2, 3), row(8, 5)])
    const scan = await cachedScan('claude', [join(root, 'projects')])
    const result = aggregateUsage(scan, '7d', [], now)
    expect(result.total).toEqual({
      input: 98,
      output: 5,
      cacheRead: 80,
      cacheWrite: 10,
      reasoning: null,
      total: 103,
    })
    expect(result.models[0].model).toBe('claude-a')
    expect(result.unpricedRecords).toBe(1)
    expect(result.estimatedCost).toBeNull()
    expect(JSON.stringify(result)).not.toContain('private content')
  })

  it('uses Pi recorded cost where available and prices only the remaining usage', async () => {
    const usage = { input: 10, output: 5, cacheRead: 20, cacheWrite: 5, totalTokens: 40 }
    const row = (id: string, cost: number) => ({
      type: 'message',
      id,
      timestamp,
      message: {
        role: 'assistant',
        provider: 'openai-codex',
        model: 'model-a',
        usage: { ...usage, cost: { total: cost } },
      },
    })
    await jsonl(join(root, 'sessions', 'project', 'session.jsonl'), [
      { type: 'session', id: 'pi-session' },
      row('a', 0.001),
      row('b', 0),
    ])
    const scan = await cachedScan('pi', [join(root, 'sessions')])
    const result = aggregateUsage(scan, 'today', [price], now)
    expect(result.total).toEqual({
      input: 70,
      output: 10,
      cacheRead: 40,
      cacheWrite: 10,
      reasoning: null,
      total: 80,
    })
    expect(result.estimatedCost).toBeCloseTo(
      0.001 + (10 * 2 + 5 * 10 + 20 * 0.2 + 5 * 2.5) / 1_000_000,
    )

    // 精确 provider 价格优先，不受价格表顺序影响，无精确项时才通过 openai-codex → openai 回退
    const openaiPrice: ModelPrice = {
      provider: 'openai',
      model: 'model-a',
      input: 2,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    }
    const codexPrice: ModelPrice = {
      provider: 'openai-codex',
      model: 'model-a',
      input: 10,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    }
    const makeScan = (provider: string) => ({
      records: [
        {
          timestamp: new Date(timestamp).getTime(),
          session: 's1',
          turn: 't1',
          tokens: {
            input: 1_000_000,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            total: 1_000_000,
          },
          turns: 1,
          parts: [
            {
              provider,
              model: 'model-a',
              tokens: {
                input: 1_000_000,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                reasoning: 0,
                total: 1_000_000,
              },
              cost: null,
              turns: 1,
            },
          ],
        },
      ],
      ttftSamples: [],
      skippedFiles: 0,
      skippedRecords: 0,
    })
    const openaiScan = makeScan('openai')
    const codexScan = makeScan('openai-codex')
    for (const ordered of [
      [openaiPrice, codexPrice],
      [codexPrice, openaiPrice],
    ]) {
      expect(aggregateUsage(openaiScan, 'today', ordered, now).estimatedCost).toBeCloseTo(2)
      expect(aggregateUsage(codexScan, 'today', ordered, now).estimatedCost).toBeCloseTo(10)
      const dashOpenai = aggregateDashboard([{ product: 'codex', scan: openaiScan }], ordered, now)
      const dashCodex = aggregateDashboard([{ product: 'pi', scan: codexScan }], ordered, now)
      expect(dashOpenai.days.at(-1)?.products[0].estimatedCost).toBeCloseTo(2)
      expect(dashCodex.days.at(-1)?.products[0].estimatedCost).toBeCloseTo(10)
    }
    expect(aggregateUsage(codexScan, 'today', [openaiPrice], now).estimatedCost).toBeCloseTo(2)
    expect(aggregateUsage(openaiScan, 'today', [codexPrice], now).estimatedCost).toBeNull()
    expect(result.unpricedRecords).toBe(0)
    const unpriced = aggregateUsage(scan, 'today', [], now)
    expect(unpriced.estimatedCost).toBe(0.001)
    expect(unpriced.unpricedRecords).toBe(1)

    const scans = [{ product: 'pi' as const, scan }]
    expect(aggregateDashboard(scans, [price], now).days.at(-1)?.products[0]).toMatchObject({
      estimatedCost: result.estimatedCost,
      unpricedRecords: 0,
    })
    expect(aggregateDashboard(scans, [], now).days.at(-1)?.products[0]).toMatchObject({
      estimatedCost: 0.001,
      unpricedRecords: 1,
    })
  })

  it('matches analysis for cross-day turns, missing fields, and same-name models', () => {
    const record = (
      day: number,
      hour: number,
      turns: number,
      cacheRead: number | null,
      provider = 'openai',
      turn = 'shared',
    ): UsageRecord => {
      const tokens = {
        input: 100,
        output: 20,
        total: 120,
        cacheRead,
        cacheWrite: 0,
        reasoning: cacheRead === null ? null : 5,
      }
      return {
        timestamp: new Date(2025, 0, day, hour).getTime(),
        session: 'session',
        turn,
        tokens,
        turns,
        parts: [{ provider, model: 'model-a', tokens, cost: null, turns }],
      }
    }
    const scan = {
      records: [
        record(10, 1, 3, null),
        record(9, 23, 1, 40),
        record(10, 0, 2, 50),
        record(10, 1, 1, 10, 'other', 'unique'),
      ],
      ttftSamples: [],
      skippedFiles: 0,
      skippedRecords: 0,
    }
    const analysis = aggregateUsage(scan, '7d', [price], now)
    const dashboard = aggregateDashboard([{ product: 'codex', scan }], [price], now)
    const products = new Set<UsageProduct>(['codex'])
    const days = buildFilteredDays(dashboard, products)
    const end = days.length - 1
    const week = aggregateDashboardRange(dashboard, days, products, end - 6, end)
    const today = aggregateDashboardRange(dashboard, days, products, end, end)

    expect(week).toMatchObject({
      total: analysis.total.total,
      cacheRead: null,
      reasoning: null,
      turns: analysis.turnCount,
      unpricedRecords: analysis.unpricedRecords,
    })
    expect(week.estimatedCost).toBeCloseTo(analysis.estimatedCost!)
    expect(week.daily.slice(-2).map(({ turns }) => turns)).toEqual([1, 3])
    expect(today.turns).toBe(4)
    expect(today.hourly.slice(0, 2).map(({ turns }) => turns)).toEqual([2, 2])
    expect(today.hourly[1].cacheRead).toBeNull()
    expect(buildBreakdownRows(dashboard, products, end - 6, end, 'agent')).toMatchObject([
      {
        turns: 4,
        cacheRead: null,
        reasoning: null,
        ttftAvgMs: null,
        estimatedCost: week.estimatedCost,
        unpricedRecords: 2,
      },
    ])
    expect(buildBreakdownRows(dashboard, products, end - 6, end, 'model')).toMatchObject([
      {
        sub: 'openai · Codex',
        turns: 3,
        cacheRead: null,
        reasoning: null,
        estimatedCost: week.estimatedCost,
        unpricedRecords: 1,
      },
      {
        sub: 'other · Codex',
        turns: 1,
        cacheRead: 10,
        reasoning: 5,
        estimatedCost: null,
        unpricedRecords: 1,
      },
    ])
    expect(buildBreakdownRows(dashboard, products, end, end, 'model')[0]).toMatchObject({
      estimatedCost: today.estimatedCost,
      unpricedRecords: 1,
    })
    expect(dashboard.days[end].products[0].sharedTurns).toHaveLength(1)
  })

  it('keeps custom dashboard dates fixed when the rolling window advances overnight', () => {
    const before = aggregateDashboard([], [], new Date(2026, 10, 24)).days
    const after = aggregateDashboard([], [], new Date(2026, 10, 25)).days
    const startDate = '2026-11-20'
    const endDate = '2026-11-22'
    const bounds = resolveCustomBounds(before, startDate, endDate)!
    const refreshed = resolveCustomBounds(after, startDate, endDate)!
    expect(refreshed).toEqual({ startIdx: bounds.startIdx - 1, endIdx: bounds.endIdx - 1 })
    expect(after[refreshed.startIdx].date).toBe(startDate)
    expect(after[refreshed.endIdx].date).toBe(endDate)
    expect(after[resolvePresetBounds('1d', after).endIdx].date).toBe('2026-11-25')

    const oldestDate = before[0].date
    expect(resolveCustomBounds(after, oldestDate, oldestDate)).toBeNull()
    expect(resolveCustomBounds(after, oldestDate, after[1].date)).toEqual({
      startIdx: 0,
      endIdx: 1,
    })
  })

  it('attributes native Pi compactions without changing recorded tokens or cost', async () => {
    const examples = [
      {
        model: 'gpt-6.1-terra',
        input: 40675,
        output: 4868,
        reasoning: 2982,
        totalTokens: 45543,
        cost: 0.065015,
      },
      {
        model: 'gpt-6.1-sol',
        input: 44255,
        output: 3988,
        reasoning: 332,
        totalTokens: 48243,
        cost: 0.12839,
      },
    ]
    for (const { model, cost, ...usage } of examples) {
      await jsonl(join(root, `${model}.jsonl`), [
        { type: 'session', id: model },
        {
          type: 'model_change',
          id: 'selection',
          parentId: null,
          provider: 'openai',
          modelId: model,
        },
        {
          type: 'message',
          id: 'response',
          parentId: 'selection',
          message: {
            role: 'assistant',
            provider: 'openai',
            model,
            api: 'openai-responses',
          },
        },
        { type: 'message', id: 'tool', parentId: 'response', message: { role: 'toolResult' } },
        {
          type: 'compaction',
          id: 'summary',
          parentId: 'tool',
          timestamp,
          fromHook: false,
          usage: { ...usage, cacheRead: 0, cacheWrite: 0, cost: { total: cost } },
        },
      ])
    }
    const result = aggregateUsage(await cachedScan('pi', [root]), 'today', [], now)
    expect(result.total).toEqual({
      input: 84930,
      output: 8856,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 3314,
      total: 93786,
    })
    expect(result.estimatedCost).toBeCloseTo(0.193405, 10)
    expect(result.sessionCount).toBe(2)
    expect(result.turnCount).toBe(2)
    expect(result.unpricedRecords).toBe(0)
    expect(result.skippedRecords).toBe(0)
    for (const example of examples) {
      expect(result.models.find((item) => item.model === example.model)).toMatchObject({
        provider: 'openai',
        tokens: { total: example.totalTokens },
        estimatedCost: example.cost,
        sessionCount: 1,
        turnCount: 1,
      })
    }
    expect(result.models).toHaveLength(2)
  })

  it('keeps Pi compaction attribution on its parent branch across model switches', async () => {
    const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 }
    const selection = (id: string, parentId: string | null, provider: string, modelId: string) => ({
      type: 'model_change',
      id,
      parentId,
      provider,
      modelId,
    })
    const response = (id: string, parentId: string, provider: string, model: string) => ({
      type: 'message',
      id,
      parentId,
      message: { role: 'assistant', provider, model, api: 'openai-responses' },
    })
    const compaction = (id: string, parentId: string) => ({
      type: 'compaction',
      id,
      parentId,
      timestamp,
      usage,
    })
    await jsonl(join(root, 'session.jsonl'), [
      { type: 'session', id: 'branches' },
      selection('select-a', null, 'openai', 'model-a'),
      response('a', 'select-a', 'openai', 'model-a'),
      selection('select-b', 'a', 'other', 'model-b'),
      response('b', 'select-b', 'other', 'model-b'),
      compaction('summary-b', 'b'),
      compaction('summary-a', 'a'),
      compaction('summary-b-again', 'summary-b'),
    ])
    const scan = await scanSessions('pi', [root])
    expect(
      scan.records.map((record) => [record.turn, record.parts[0].provider, record.parts[0].model]),
    ).toEqual([
      ['summary-b', 'other', 'model-b'],
      ['summary-a', 'openai', 'model-a'],
      ['summary-b-again', 'other', 'model-b'],
    ])
    const result = aggregateUsage(scan, 'today', [price], now)
    expect(result.total.total).toBe(45)
    expect(result.models.find((item) => item.model === 'model-a')?.estimatedCost).toBeCloseTo(
      0.00007,
      10,
    )
  })

  it('leaves unconfirmed, routed and extension Pi summaries unattributed', async () => {
    const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 }
    const summary = (id: string, parentId: string | null, extra = {}) => ({
      type: 'compaction',
      id,
      parentId,
      timestamp,
      usage,
      ...extra,
    })
    await jsonl(join(root, 'session.jsonl'), [
      { type: 'session', id: 'uncertain' },
      {
        type: 'model_change',
        id: 'select',
        parentId: null,
        provider: 'openai',
        modelId: 'model-a',
      },
      {
        type: 'message',
        id: 'a',
        parentId: 'select',
        message: {
          role: 'assistant',
          provider: 'openai',
          model: 'model-a',
          api: 'openai-responses',
        },
      },
      summary('hook', 'a', { fromHook: true }),
      summary('missing', 'not-found'),
      summary('root', null),
      summary('branch', 'a', { type: 'branch_summary', fromId: 'a' }),
      { type: 'model_change', id: 'switch', parentId: 'a', provider: 'other', modelId: 'model-b' },
      summary('no-response', 'switch'),
      { type: 'model_change', id: 'virtual', parentId: 'a', provider: 'openai', modelId: 'router' },
      {
        type: 'message',
        id: 'virtual-response',
        parentId: 'virtual',
        message: { role: 'assistant', provider: 'openai', model: 'router', api: 'pi-virtual' },
      },
      summary('virtual-summary', 'virtual-response'),
      {
        type: 'message',
        id: 'routed-response',
        parentId: 'virtual',
        message: {
          role: 'assistant',
          provider: 'openai',
          model: 'model-a',
          api: 'openai-responses',
        },
      },
      summary('routed-summary', 'routed-response'),
      {
        type: 'message',
        id: 'legacy-response',
        parentId: 'select',
        message: { role: 'assistant', provider: 'openai', model: 'model-a' },
      },
      summary('unconfirmed-api', 'legacy-response'),
    ])
    const result = aggregateUsage(await scanSessions('pi', [root]), 'today', [price], now)
    expect(result.total.total).toBe(120)
    expect(result.models).toHaveLength(1)
    expect(result.models[0]).toMatchObject({
      provider: '',
      model: '未知模型',
      tokens: { total: 120 },
    })
    expect(result.unpricedRecords).toBe(8)
    expect(result.estimatedCost).toBeNull()
    expect(result.skippedRecords).toBe(0)
  })

  it('deduplicates Grok prompt snapshots and retains unknown-model remainder', async () => {
    const row = (input: number) => ({
      params: {
        sessionId: 'grok-session',
        _meta: { agentTimestampMs: new Date(timestamp).getTime() },
        update: {
          prompt_id: 'prompt',
          usage: {
            inputTokens: input,
            outputTokens: 20,
            cachedReadTokens: 10,
            numTurns: 2,
            modelUsage: {
              'grok-a': { inputTokens: 80, outputTokens: 15, cachedReadTokens: 10, modelCalls: 1 },
            },
          },
        },
      },
    })
    await jsonl(join(root, 'sessions', 'project', 'updates.jsonl'), [row(90), row(100)])
    const result = aggregateUsage(
      await cachedScan('grok', [join(root, 'sessions')]),
      'today',
      [],
      now,
    )
    expect(result.total.total).toBe(120)
    expect(result.turnCount).toBe(2)
    expect(result.models.map((item) => [item.model, item.tokens.total])).toEqual([
      ['grok-a', 95],
      ['未知模型', 25],
    ])
    expect(result.unpricedRecords).toBe(2)
  })

  it('does not attribute an inconsistent Grok model breakdown or treat it as priced', async () => {
    await jsonl(join(root, 'updates.jsonl'), [
      {
        params: {
          sessionId: 'session',
          _meta: { agentTimestampMs: new Date(timestamp).getTime() },
          update: {
            prompt_id: 'prompt',
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              modelUsage: { 'model-a': { inputTokens: 20, outputTokens: 5, cachedReadTokens: 0 } },
            },
          },
        },
      },
    ])
    const result = aggregateUsage(
      await scanSessions('grok', [root]),
      'today',
      [{ ...price, provider: 'xai' }],
      now,
    )
    expect(result.total.total).toBe(15)
    expect(result.models.map((item) => [item.model, item.tokens.total])).toEqual([['未知模型', 15]])
    expect(result.unpricedRecords).toBe(1)
    expect(result.skippedRecords).toBe(1)
  })

  it('uses local day boundaries, excludes future days and preserves null breakdowns', async () => {
    const row = (id: string, day: number) => ({
      type: 'message',
      id,
      timestamp: new Date(2025, 0, day, 10).toISOString(),
      message: {
        role: 'assistant',
        provider: 'openai',
        model: 'model-a',
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
      },
    })
    await jsonl(join(root, 'session.jsonl'), [
      { type: 'session', id: 'date' },
      row('a', 4),
      row('b', 3),
      row('c', 11),
      {
        type: 'message',
        id: 'invalid',
        timestamp,
        message: {
          role: 'assistant',
          usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
        },
      },
    ])
    const result = aggregateUsage(await scanSessions('pi', [root]), '7d', [price], now)
    expect(result.total.total).toBe(2)
    expect(result.skippedRecords).toBe(1)
    expect(result.trend).toHaveLength(7)
    expect(result.trend[0].total).toBe(2)
  })

  it('normalizes Pi separate reasoning tokens when totalTokens includes reasoning', async () => {
    const row = (id: string, usage: Record<string, number>) => ({
      type: 'message',
      id,
      timestamp,
      message: { role: 'assistant', provider: 'cliproxyapi', model: 'gemini-a', usage },
    })
    await jsonl(join(root, 'session.jsonl'), [
      { type: 'session', id: 'reasoning' },
      row('separate-gt', {
        input: 100,
        output: 15,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 231,
        totalTokens: 346,
      }),
      row('separate-le', {
        input: 100,
        output: 50,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 20,
        totalTokens: 170,
      }),
      row('mismatch', {
        input: 100,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 30,
        totalTokens: 110,
      }),
    ])
    const scan = await scanSessions('pi', [root])
    expect(scan.skippedRecords).toBe(1)
    expect(scan.records.map((item) => item.tokens)).toEqual([
      { input: 100, output: 246, cacheRead: 0, cacheWrite: 0, reasoning: 231, total: 346 },
      { input: 100, output: 70, cacheRead: 0, cacheWrite: 0, reasoning: 20, total: 170 },
    ])
  })

  it('ignores oversized lines without usage and counts oversized usage lines as skipped', async () => {
    const padding = 'a'.repeat(8 * 1024 * 1024 + 32)
    await jsonl(join(root, 'session.jsonl'), [
      { type: 'session', id: 'oversized' },
      {
        type: 'message',
        id: 'image',
        timestamp,
        message: { role: 'toolResult', content: padding },
      },
      {
        type: 'message',
        id: 'with-usage',
        timestamp,
        message: {
          role: 'assistant',
          content: padding,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
        },
      },
    ])
    const scan = await scanSessions('pi', [root])
    expect(scan.records).toHaveLength(0)
    expect(scan.skippedRecords).toBe(1)
  })

  it('resolves configured homes without exposing paths through the result', () => {
    const env = {
      CODEX_HOME: join(root, 'codex'),
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      PI_CODING_AGENT_DIR: '~/pi-alt',
      GROK_HOME: join(root, 'grok'),
    }
    expect(sessionRoots('codex', root, env)).toEqual([
      join(root, 'codex', 'sessions'),
      join(root, 'codex', 'archived_sessions'),
    ])
    expect(sessionRoots('claude', root, env)).toEqual([join(root, 'claude', 'projects')])
    expect(sessionRoots('pi', root, env)).toEqual([join(root, 'pi-alt', 'sessions')])
    expect(sessionRoots('grok', root, env)).toEqual([join(root, 'grok', 'sessions')])
  })
})

describe('session parsing cache', () => {
  const row = (id: string, input = 10, day = 10) => ({
    type: 'message',
    id,
    timestamp: new Date(2025, 0, day, 10).toISOString(),
    message: {
      role: 'assistant',
      provider: 'openai',
      model: 'model-a',
      content: 'private chat body',
      usage: { input, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: input + 5 },
    },
  })

  it('reparses only changed files, prunes deletions and reaggregates ranges and prices', async () => {
    const roots = [join(root, 'sessions')]
    const cache = join(root, 'cache', 'pi.json')
    const a = join(roots[0], 'a.jsonl')
    const b = join(roots[0], 'b.jsonl')
    await jsonl(a, [row('a')])
    await jsonl(b, [row('b', 20, 9)])
    const first = await scanSessions('pi', roots, cache)
    expect(aggregateUsage(first, 'today', [price], now).total.total).toBe(15)
    const read = vi.mocked(fs.createReadStream).mockClear()
    const warm = await scanSessions('pi', roots, cache)
    expect(read).not.toHaveBeenCalled()
    expect(aggregateUsage(warm, '7d', [price], now).total.total).toBe(40)
    expect(aggregateUsage(warm, 'today', [{ ...price, input: 4 }], now).estimatedCost).toBeCloseTo(
      0.00009,
    )
    expect(aggregateUsage(warm, 'today', [price], new Date(2025, 0, 11, 12)).total.total).toBe(0)

    const before = await lstat(a)
    await jsonl(a, [row('a', 30)])
    await utimes(a, before.atime, before.mtime)
    expect((await lstat(a)).size).toBe(before.size)
    let scan = await scanSessions('pi', roots, cache)
    expect(read.mock.calls.map(([path]) => path)).toEqual([a])
    expect(scan.records.find((record) => record.turn === 'a')?.tokens.total).toBe(35)
    read.mockClear()

    await appendFile(a, `${JSON.stringify(row('new'))}\n`)
    await jsonl(join(roots[0], 'c.jsonl'), [row('c')])
    await rm(b)
    scan = await scanSessions('pi', roots, cache)
    expect(
      read.mock.calls
        .map(([path]) => path)
        .sort((left, right) => String(left).localeCompare(String(right))),
    ).toEqual([a, join(roots[0], 'c.jsonl')])
    expect(
      scan.records.map((record) => record.turn).sort((left, right) => left.localeCompare(right)),
    ).toEqual(['a', 'c', 'new'])
    const stored = await readFile(cache, 'utf8')
    expect(stored).not.toContain('private chat body')
    expect(stored).not.toContain(b)
    if (process.platform !== 'win32') expect((await lstat(cache)).mode & 0o777).toBe(0o600)
  })

  it('rebuilds damaged, incompatible and mismatched caches instead of trusting them', async () => {
    const roots = [join(root, 'sessions')]
    const cache = join(root, 'cache.json')
    await jsonl(join(roots[0], 'a.jsonl'), [row('a')], '{incomplete')
    const expected = await scanSessions('pi', roots, cache)
    const original = JSON.parse(await readFile(cache, 'utf8'))
    const invalid = structuredClone(original)
    invalid.files[0][1].records[0][1].tokens.input = -1
    const read = vi.mocked(fs.createReadStream).mockClear()
    for (const content of [
      '{broken',
      JSON.stringify({ ...original, version: 99 }),
      JSON.stringify({ ...original, roots: [join(root, 'other')] }),
      JSON.stringify({ ...original, product: 'codex' }),
      JSON.stringify(invalid),
    ]) {
      await writeFile(cache, content)
      read.mockClear()
      expect(await scanSessions('pi', roots, cache)).toEqual(expected)
      expect(read).toHaveBeenCalledOnce()
    }
    read.mockClear()
    expect(await scanSessions('pi', roots, cache)).toEqual(expected)
    expect(read).not.toHaveBeenCalled()
    expect(expected.skippedRecords).toBe(1)
  })

  it('does not cache a session that changes during parsing or reuse an unreadable changed file', async () => {
    const roots = [join(root, 'sessions')]
    const cache = join(root, 'cache.json')
    const source = join(roots[0], 'a.jsonl')
    await jsonl(source, [row('a')])
    const fingerprint = vi
      .spyOn(sessionCache, 'sessionFingerprint')
      .mockResolvedValueOnce('before')
      .mockResolvedValueOnce('after')
    expect((await scanSessions('pi', roots, cache)).records).toHaveLength(1)
    expect(JSON.parse(await readFile(cache, 'utf8')).files).toEqual([])
    fingerprint.mockRestore()
    await scanSessions('pi', roots, cache)

    await jsonl(source, [row('a', 30)])
    const read = vi.mocked(fs.createReadStream).mockImplementationOnce(() => {
      throw new Error('unreadable')
    })
    expect(await scanSessions('pi', roots, cache)).toEqual({
      records: [],
      ttftSamples: [],
      skippedFiles: 1,
      skippedRecords: 0,
    })
    read.mockRestore()
    expect((await scanSessions('pi', roots, cache)).records[0].tokens.total).toBe(35)
  })

  it('still returns statistics when the cache directory is not writable', async () => {
    await jsonl(join(root, 'a.jsonl'), [row('a')])
    const blocked = join(root, 'blocked')
    await writeFile(blocked, 'not a directory')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect((await scanSessions('pi', [root], join(blocked, 'pi.json'))).records).toHaveLength(1)
    expect(warning).toHaveBeenCalledWith('无法保存统计缓存，本次统计仍可用。')
  })
})

describe('clearing analytics cache', () => {
  it('clears every Agent cache without touching sessions, prices or another profile', async () => {
    const directory = join(root, 'cache', 'usage-analytics')
    const other = join(root, 'other-profile', 'usage-analytics', 'pi.json')
    const source = join(root, 'sessions', 'one.jsonl')
    const pricing = join(root, 'model-pricing.json')
    await jsonl(source, [{ private: 'session contents' }])
    await mkdir(directory, { recursive: true })
    await mkdir(join(other, '..'), { recursive: true })
    await writeFile(other, 'other profile')
    const prices = new ModelPrices(pricing)
    await prices.save(price, false)
    for (const product of ['pi', 'codex', 'claude', 'grok'])
      await writeFile(join(directory, `${product}.json`), 'cached usage')
    const service = new UsageAnalyticsService(prices, directory)
    const clearing = service.clearCache()
    expect(service.clearCache()).toBe(clearing)
    await clearing
    await expect(lstat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(source, 'utf8')).toContain('session contents')
    expect(await prices.list()).toEqual([price])
    expect(await readFile(other, 'utf8')).toBe('other profile')
    await expect(service.clearCache()).resolves.toBeUndefined()
    service.dispose()
  })

  it('waits for active and cancelled workers before deleting, then releases queued queries', async () => {
    const directory = join(root, 'cache')
    await mkdir(directory)
    await writeFile(join(directory, 'pi.json'), 'old cache')
    const prices = new ModelPrices(join(root, 'prices.json'))
    vi.spyOn(prices, 'list').mockResolvedValue([])
    const service = new UsageAnalyticsService(prices, directory)
    const empty = aggregateUsage(
      { records: [], ttftSamples: [], skippedFiles: 0, skippedRecords: 0 },
      'all',
      [],
      now,
    )
    const first = service.query('pi', 'today').catch((error: Error) => error.message)
    await vi.waitFor(() => expect(Worker).toHaveBeenCalledTimes(1))
    const oldWorker = vi.mocked(Worker).mock.instances[0]
    let finishStopping!: (code: number) => void
    const stopping = new Promise<number>((resolve) => {
      finishStopping = resolve
    })
    vi.mocked(oldWorker).terminate.mockReturnValue(stopping)
    const second = service.query('codex', '7d')
    await vi.waitFor(() => expect(Worker).toHaveBeenCalledTimes(2))
    const clearing = service.clearCache()
    const queued = service.query('pi', 'all')
    vi.mocked(Worker).mock.instances[1].emit('message', { ok: true, value: empty })
    await second
    expect(Worker).toHaveBeenCalledTimes(2)
    expect(await readFile(join(directory, 'pi.json'), 'utf8')).toBe('old cache')
    await writeFile(join(directory, 'pi.json'), 'late worker write')
    finishStopping(0)
    await clearing
    expect(await first).toBe('统计已取消。')
    await expect(lstat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
    await vi.waitFor(() => expect(Worker).toHaveBeenCalledTimes(3))
    vi.mocked(Worker).mock.instances[2].emit('message', { ok: true, value: empty })
    expect(await queued).toEqual(empty)
    service.dispose()
  })

  it('reports deletion failures, permits retry and does not run queued queries after disposal', async () => {
    const blocked = join(root, 'blocked')
    const directory = join(blocked, 'cache')
    await writeFile(blocked, 'not a directory')
    const service = new UsageAnalyticsService(new ModelPrices(join(root, 'prices.json')), directory)
    await expect(service.clearCache()).rejects.toThrow('无法清除统计分析缓存')
    await rm(blocked)
    await mkdir(directory, { recursive: true })
    const clearing = service.clearCache()
    const queued = service.query('pi', 'today')
    service.dispose()
    await clearing
    await expect(queued).rejects.toThrow('统计已取消。')
    expect(Worker).not.toHaveBeenCalled()
  })
})

describe('model pricing', () => {
  it('rejects the old pricing format at model-pricing.json without rewriting it', async () => {
    const file = join(root, 'model-pricing.json')
    const original = JSON.stringify({ version: 1, prices: [price] })
    await writeFile(file, original)
    await expect(new ModelPrices(file).list()).rejects.toThrow('原文件已保留')
    expect(await readFile(file, 'utf8')).toBe(original)
  })

  it('saves atomically, rejects accidental replacement and does not overwrite imported prices', async () => {
    const store = new ModelPrices(join(root, 'prices.json'))
    await store.save(price, false)
    await expect(store.save({ ...price, input: 9 }, false)).rejects.toThrow('已存在')
    expect(
      await store.import([
        { ...price, input: 9 },
        { ...price, model: 'model-b' },
      ]),
    ).toBe(1)
    expect(await store.list()).toEqual([price, { ...price, model: 'model-b' }])
    await store.save({ ...price, input: 3 }, true)
    await store.remove({ provider: 'openai', model: 'model-b' })
    expect((await store.list())[0].input).toBe(3)
  })

  it('keeps an unreadable pricing file intact', async () => {
    const path = join(root, 'prices.json')
    await writeFile(path, '{broken')
    const store = new ModelPrices(path)
    await expect(store.save(price, false)).rejects.toThrow('原文件已保留')
    expect(await readFile(path, 'utf8')).toBe('{broken')
  })

  it('imports OpenRouter prices per million tokens and preserves missing rates and model efforts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          data: [
            {
              id: 'google/gemini-4-neon',
              pricing: {
                prompt: '0.000003',
                completion: '1.5e-5',
                input_cache_read: '0.00000015',
                input_cache_write: '0.0000000833333333333333',
              },
              reasoning: { supported_efforts: ['xhigh', 'high', 'medium', 'low'] },
            },
            {
              id: 'openai/model-a',
              pricing: { prompt: '0', completion: '0.00001', input_cache_read: '-1' },
            },
            { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } },
          ],
        }),
      ),
    )
    const store = new ModelPrices(join(root, 'prices.json'))
    expect(await store.import(await fetchModelPrices())).toBe(2)
    expect(await store.list()).toEqual([
      {
        provider: 'google',
        model: 'gemini-4-neon',
        input: 3,
        output: 15,
        cacheRead: 0.15,
        cacheWrite: 0.0833333333333333,
        reasoningEfforts: ['xhigh', 'high', 'medium', 'low'],
      },
      {
        provider: 'openai',
        model: 'model-a',
        input: 0,
        output: 10,
        cacheRead: null,
        cacheWrite: null,
      },
    ])
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://openrouter.ai/api/v1/models',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('prices supported Antigravity reasoning suffixes without overriding exact prices', async () => {
    const roots = sessionRoots('agy', root)
    const model = 'gemini-4-neon'
    const models = [model, `${model}-high`, `${model}-low`, `${model}-medium`, `${model}-unknown`]
    await jsonl(
      join(roots[0], 'run', '.system_generated', 'logs', 'transcript.jsonl'),
      models.map((id, step) => ({
        type: 'PLANNER_RESPONSE',
        created_at: timestamp,
        step_index: step,
        model: id,
        input_tokens: 1_000_000,
        cache_read_tokens: 0,
        output_tokens: 0,
      })),
    )
    const scan = await scanSessions('agy', roots)
    const prices: ModelPrice[] = [
      { ...price, provider: 'google', model, reasoningEfforts: ['high', 'low'] },
      { ...price, provider: 'google', model: `${model}-high`, input: 3 },
    ]
    const result = aggregateUsage(scan, 'all', prices, now)
    const costs = new Map(result.models.map((item) => [item.model, item.estimatedCost]))
    expect(models.map((id) => costs.get(id))).toEqual([2, 3, 2, null, null])
    expect(
      aggregateDashboard([{ product: 'agy', scan }], prices, now).days.at(-1)?.products[0],
    ).toMatchObject({ estimatedCost: 7, unpricedRecords: 2 })
  })
})
