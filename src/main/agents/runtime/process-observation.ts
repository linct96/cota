import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, isAbsolute } from 'node:path'
import { realpath } from 'node:fs/promises'
import type { AgentProvider } from '../../../shared/contracts'
import { isWindows, powershell } from '../../system/platform'
import { windowsProcesses } from '../../system/windows-processes'

export interface AgentProcessRow {
  pid: number
  parent: number
  group: number
  foreground: number
  stat: string
  started: string
  command?: string
  provider?: AgentProvider
}

export function parseAgentProcesses(stdout: string): AgentProcessRow[] {
  return stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const match =
        /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})(?:\s+(.+?))?\s*$/.exec(
          line,
        )
      if (!match) throw new Error('无法识别 Agent 进程身份。')
      return {
        pid: Number(match[1]),
        parent: Number(match[2]),
        group: Number(match[3]),
        foreground: Number(match[4]),
        stat: match[5],
        started: match[6],
        command: match[7],
      }
    })
}

let pending: Promise<AgentProcessRow[]> | undefined
let cached: { at: number; rows: AgentProcessRow[] } | undefined
async function processSnapshot(fresh: boolean): Promise<AgentProcessRow[]> {
  if (!fresh && cached && Date.now() - cached.at < 500) return cached.rows
  if (pending) return pending
  pending = promisify(execFile)(
    '/bin/ps',
    ['-axo', 'pid=,ppid=,pgid=,tpgid=,stat=,lstart=,comm='],
    {
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' },
      timeout: 1000,
      maxBuffer: 4 * 1024 * 1024,
    },
  )
    .then(({ stdout }) => {
      const rows = parseAgentProcesses(stdout)
      cached = { at: Date.now(), rows }
      return rows
    })
    .finally(() => {
      pending = undefined
    })
  return pending
}

export interface AgentProcessIndex {
  rows: readonly AgentProcessRow[]
  byPid: Map<number, AgentProcessRow>
  childrenByParent: Map<number, AgentProcessRow[]>
}

export type AgentProcessTable = readonly AgentProcessRow[] | AgentProcessIndex

export function indexAgentProcesses(rows: readonly AgentProcessRow[]): AgentProcessIndex {
  const byPid = new Map<number, AgentProcessRow>()
  const childrenByParent = new Map<number, AgentProcessRow[]>()
  for (const row of rows) {
    if (!byPid.has(row.pid)) byPid.set(row.pid, row)
    const children = childrenByParent.get(row.parent)
    if (children) children.push(row)
    else childrenByParent.set(row.parent, [row])
  }
  return { rows, byPid, childrenByParent }
}

function asProcessIndex(table: AgentProcessTable): AgentProcessIndex {
  return 'byPid' in table ? table : indexAgentProcesses(table)
}

export function agentOwner(
  table: AgentProcessTable,
  rootPid: number,
  reporterPid: number,
  agentRoot = false,
): AgentProcessRow | undefined {
  const index = asProcessIndex(table)
  if (isWindows) {
    const root = index.byPid.get(rootPid)
    if (!root?.started) return
    // Windows has no POSIX foreground group. Reject sibling jobs rather than guess ownership.
    let childCount = 0
    for (const child of index.childrenByParent.get(rootPid) ?? []) {
      if (
        (child.pid === rootPid || child.started >= root.started) &&
        !/^(?:conhost|OpenConsole)\.exe$/i.test(child.command || '')
      ) {
        if (++childCount > 1) return
      }
    }
    let row = index.byPid.get(reporterPid)
    const seen = new Set<number>()
    while (row && row.pid !== rootPid && !seen.has(row.pid)) {
      seen.add(row.pid)
      const parent = index.byPid.get(row.parent)
      if (!parent?.started || row.started < parent.started) return
      if (row.parent === rootPid) return row
      row = parent
    }
    return row?.pid === rootPid ? root : undefined
  }
  const root = index.byPid.get(rootPid)
  if (!root || root.foreground <= 0 || /[TZ]/.test(root.stat)) return
  let row = index.byPid.get(reporterPid)
  const seen = new Set<number>()
  while (row && row.pid !== rootPid && !seen.has(row.pid)) {
    seen.add(row.pid)
    if (row.parent === rootPid) {
      if (/[TZ]/.test(row.stat)) return
      if (row.group === root.foreground) return row
      // Native Hooks use setsid; only an explicit foreground Agent root may own detached helpers.
      return agentRoot && root.group === root.foreground ? root : undefined
    }
    row = index.byPid.get(row.parent)
  }
  // exec replaces the PTY shell; its foreground group still owns the same terminal.
  if (row?.pid === rootPid && root.group === root.foreground) return root
}

function nativeProvider(command = ''): AgentProvider | undefined {
  const name = basename(command).replace(/\.exe$/i, '')
  if (name === 'claude' || name === 'pi' || name === 'codex' || name === 'agy') return name
  if (/^codex-(?:aarch64|x86_64|arm64)(?:-[a-z0-9_]+)+$/.test(name)) return 'codex'
}

function nodeEntrypoint(command: string): string | undefined {
  // shortcut: ambiguous paths/Node flags stay unknown; use explicit menu launches for custom launchers.
  const match = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command)
  const executable = match?.[1] ?? match?.[2] ?? match?.[3]
  if (executable && ['node', 'nodejs'].includes(basename(executable).replace(/\.exe$/i, '')))
    return match?.[4] ?? match?.[5] ?? match?.[6]
}

function entrypointProvider(entrypoint: string): AgentProvider | undefined {
  entrypoint = entrypoint.replaceAll('\\', '/')
  if (
    /(?:^|\/)node_modules\/@(?:earendil-works|mariozechner)\/pi-coding-agent\/dist\/(?:bundle\/)?cli\.js$/.test(
      entrypoint,
    )
  )
    return 'pi'
  if (/(?:^|\/)node_modules\/@anthropic-ai\/claude-code\/cli\.js$/.test(entrypoint)) return 'claude'
  if (/(?:^|\/)node_modules\/@openai\/codex\/bin\/codex\.js$/.test(entrypoint)) return 'codex'
}

export function recognizeNodeAgent(command: string): AgentProvider | undefined {
  const entrypoint = nodeEntrypoint(command)
  return entrypoint ? entrypointProvider(entrypoint) : undefined
}

function terminalProcesses(
  index: AgentProcessIndex,
  rootPids: readonly number[],
): AgentProcessRow[] {
  const roots = new Set(rootPids)
  // Windows npm .cmd shims insert cmd.exe between the PTY shell and the CLI runtime.
  if (isWindows) {
    for (const pid of rootPids) {
      for (const child of index.childrenByParent.get(pid) ?? []) {
        if (/^cmd\.exe$/i.test(child.command || '')) roots.add(child.pid)
      }
    }
  }
  // Only explicit terminal jobs are eligible, never arbitrary descendants of an app or scheduler.
  const seen = new Set<number>()
  const result: AgentProcessRow[] = []
  const add = (row: AgentProcessRow | undefined) => {
    if (!row || seen.has(row.pid)) return
    seen.add(row.pid)
    result.push(row)
  }
  for (const pid of roots) {
    add(index.byPid.get(pid))
    for (const child of index.childrenByParent.get(pid) ?? []) add(child)
  }
  return result
}

export async function agentProcesses(
  fresh = false,
  rootPids: readonly number[] = [],
): Promise<AgentProcessRow[]> {
  if (isWindows) {
    const snapshot = await windowsProcesses(fresh)
    const rows: AgentProcessRow[] = snapshot.map((row) => ({
      ...row,
      group: row.pid,
      foreground: row.pid,
      stat: 'S',
    }))
    if (!rootPids.length) return rows
    const index = indexAgentProcesses(rows)
    const wrappers = terminalProcesses(index, rootPids)
      .filter((row) => /^node(?:js)?\.exe$/i.test(row.command || ''))
      .slice(0, 64)
    if (wrappers.length) {
      try {
        const filter = wrappers.map((row) => `ProcessId = ${row.pid}`).join(' OR ')
        const { stdout } = await promisify(execFile)(
          powershell,
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); @(Get-CimInstance -ClassName Win32_Process -Filter $env:COTA_PROCESS_FILTER -Property ProcessId,ParentProcessId,CreationDate,CommandLine | ForEach-Object { [pscustomobject]@{ pid=[int]$_.ProcessId; parent=[int]$_.ParentProcessId; started=$_.CreationDate.ToUniversalTime().ToString('o'); command=$_.CommandLine } }) | ConvertTo-Json -Compress",
          ],
          {
            windowsHide: true,
            timeout: 5000,
            maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, COTA_PROCESS_FILTER: filter },
          },
        )
        const wrapperByPid = new Map(wrappers.map((row) => [row.pid, row]))
        for (const current of JSON.parse(stdout.trim()) as {
          pid: number
          parent: number
          started: string
          command: string
        }[]) {
          const row = wrapperByPid.get(current.pid)
          if (row && row.parent === current.parent && row.started === current.started)
            row.provider = recognizeNodeAgent(current.command || '')
        }
      } catch {
        /* Missing Node entrypoint evidence leaves identity unknown. */
      }
    }
    return rows
  }
  const rows = await processSnapshot(fresh)
  if (!rootPids.length) return rows
  const index = indexAgentProcesses(rows)
  const wrappers = terminalProcesses(index, rootPids)
    .filter(
      (row) =>
        ['node', 'nodejs'].includes(basename(row.command || '')) &&
        !/[TZ]/.test(row.stat) &&
        row.group === row.foreground &&
        rootPids.some((pid) => agentOwner(index, pid, row.pid)),
    )
    .slice(0, 64)
  if (!wrappers.length) return rows
  try {
    // Only inspect owned foreground Node entrypoints; never retain or publish their argv.
    const { stdout } = await promisify(execFile)(
      '/bin/ps',
      [
        '-ww',
        '-p',
        wrappers.map((row) => row.pid).join(','),
        '-o',
        'pid=,ppid=,pgid=,tpgid=,stat=,lstart=,args=',
      ],
      {
        env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' },
        timeout: 1000,
        maxBuffer: 4 * 1024 * 1024,
      },
    )
    const wrapperByPid = new Map(wrappers.map((row) => [row.pid, row]))
    const providers = new Map<number, AgentProvider>()
    for (const current of parseAgentProcesses(stdout)) {
      const previous = wrapperByPid.get(current.pid)
      if (
        !previous ||
        previous.started !== current.started ||
        previous.parent !== current.parent ||
        previous.group !== current.group ||
        current.foreground !== current.group ||
        /[TZ]/.test(current.stat)
      )
        continue
      const entrypoint = nodeEntrypoint(current.command || '')
      if (!entrypoint || !isAbsolute(entrypoint)) continue
      const provider =
        recognizeNodeAgent(current.command || '') ??
        entrypointProvider(await realpath(entrypoint).catch(() => ''))
      if (provider) providers.set(current.pid, provider)
    }
    if (!providers.size) return rows
    const wrapperSet = new Set(wrappers)
    return rows.map((row) =>
      wrapperSet.has(row) && providers.has(row.pid)
        ? { ...row, provider: providers.get(row.pid) }
        : row,
    )
  } catch {
    // Missing argv evidence must not hide native agents or imply an existing agent exited.
    return rows
  }
}

export function foregroundAgent(
  table: AgentProcessTable,
  rootPid: number,
): { owner: AgentProcessRow; process: AgentProcessRow; provider: AgentProvider } | undefined {
  const index = asProcessIndex(table)
  const root = index.byPid.get(rootPid)
  if (!root) return
  const candidates = []
  for (const row of terminalProcesses(index, [rootPid])) {
    if ((!isWindows && row.group !== root.foreground) || /[TZ]/.test(row.stat)) continue
    const provider = row.provider ?? nativeProvider(row.command)
    if (!provider) continue
    const owner = agentOwner(index, rootPid, row.pid)
    if (owner) candidates.push({ owner, process: row, provider })
  }
  // Process identity never authorizes Hooks; mixed or sibling agents remain ambiguous.
  if (candidates.length === 1) return candidates[0]
}
