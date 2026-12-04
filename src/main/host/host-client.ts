import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import { constants, copyFile, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, normalize } from 'node:path'
import { tmpdir } from 'node:os'
import { HOST_PROTOCOL, readMessages, sendMessage } from './host-protocol'
import type { HostMethods } from './host-protocol'
import type { AgentUpdate, TerminalEvent, TerminalHostEvent } from '../../shared/contracts'
import { MAX_TERMINALS } from '../../shared/contracts'
import { hostDiagnostics, hostErrorCode } from './host-diagnostics'
import type { HostDiagnostic } from './host-diagnostics'
import { hostEndpoint, isWindows, powershell, removeEndpoint } from '../system/platform'
import { stopProcessTree } from '../system/process-tree'
import { macProcessIdentity } from '../system/mac-process-identity'
import { readProcessSnapshot } from '../system/process-snapshot'
import { writePrivate } from '../accounts/files'

type HostRecovery = {
  open: () => Promise<Socket>
  token: string
  notify: (event: TerminalHostEvent) => void
  log: HostDiagnostic
}

const REQUEST_TIMEOUT = 30_000
const PROBE_TIMEOUT = 3_000
const RECONNECT_DELAYS = [0, 300, 1_000, 3_000]
const DEADLINE_TICK_MS = 250
const DEADLINE_LATE_MS = 100

class HostRequestTimeout extends Error {}

function startRequestDeadline(timeoutMs: number, expire: () => void): () => void {
  let remaining = timeoutMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    const delay = Math.min(remaining || DEADLINE_TICK_MS, DEADLINE_TICK_MS)
    const due = performance.now() + delay
    timer = setTimeout(() => {
      remaining = Math.max(0, remaining - delay)
      // An overdue timer can run before socket I/O after a freeze. Give the reply a turn first.
      if (remaining > 0 || performance.now() > due + DEADLINE_LATE_MS) arm()
      else expire()
    }, delay)
  }
  arm()
  return () => clearTimeout(timer)
}

export class HostClient {
  private socket: Socket | undefined
  private ready = true
  private stopped = false
  private recovery: HostRecovery | undefined
  private retry: Promise<void> | undefined
  private probingEpoch: number | undefined
  private resumeProbeEpoch = 0
  private nextId = 0
  private generation = 0
  private attachmentQueue = Promise.resolve()
  private recentDrops = 0
  private connectedAt = Date.now()
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      cancelDeadline: () => void
    }
  >()
  private attachments = new Map<string, string>()
  private expiredAttaches = new Map<number, [id: string, attachmentId: string]>()
  private attachmentEpoch = 0

  constructor(
    socket: Socket,
    private readonly send: (event: TerminalEvent) => void,
    private readonly sendAgent: (event: AgentUpdate) => void = () => {},
    readonly pid?: number,
  ) {
    this.bind(socket)
  }

  enableRecovery(recovery: HostRecovery): void {
    this.recovery = recovery
    if (!this.ready) void this.reconnect()
  }

  get connectionState(): Exclude<TerminalHostEvent, 'resumed'> {
    return this.ready && this.socket && !this.socket.destroyed
      ? 'connected'
      : this.retry
        ? 'reconnecting'
        : 'disconnected'
  }

  get connectionGeneration(): number {
    if (this.connectionState !== 'connected') throw new Error('Terminal Host 未连接；操作未发送。')
    return this.generation
  }

  assertConnection(generation: number): void {
    if (generation !== this.connectionGeneration)
      throw new Error('Terminal Host 连接已变化；操作未发送，请重试。')
  }

  private bind(socket: Socket, agentUpdates?: Map<string, AgentUpdate>): void {
    this.generation++
    this.socket = socket
    let reason = 'peer-close'
    socket.on('error', (error) => {
      reason = hostErrorCode(error)
      socket.destroy()
    })
    socket.on('close', () => {
      if (this.socket !== socket) return
      const wasReady = this.ready
      this.ready = false
      this.socket = undefined
      if (!this.stopped) this.log('socket-close', { reason, pending: this.pending.size })
      for (const request of this.pending.values()) {
        request.cancelDeadline()
        request.reject(new Error('Terminal Host 连接已断开；操作结果未知。'))
      }
      this.pending.clear()
      this.expiredAttaches.clear()
      this.attachmentQueue = Promise.resolve()
      const attachments = [...this.attachments]
      this.attachments.clear()
      if (!wasReady) return
      if (!this.stopped || !this.recovery) this.sendAgent({ type: 'disconnected' })
      if (this.stopped) return
      if (this.recovery) {
        // Bound immediate reconnect/drop loops such as a repeatedly overloaded receiver.
        if (Date.now() - this.connectedAt > 15_000) this.recentDrops = 0
        if (++this.recentDrops <= RECONNECT_DELAYS.length) void this.reconnect()
        else this.recovery.notify('disconnected')
      } else {
        for (const [id, attachmentId] of attachments)
          this.send({
            type: 'error',
            id,
            attachmentId,
            error: 'Terminal Host 连接已断开；请重新打开应用以重连。',
          })
      }
    })
    readMessages(
      socket,
      (message) => {
        if (this.socket !== socket || socket.destroyed) return
        if (message.type === 'agent') {
          if (this.ready) this.sendAgent(message.event)
          else if (message.event.type === 'state' || message.event.type === 'removed') {
            const event = message.event
            const id = event.type === 'state' ? event.session.terminalId : event.terminalId
            if (agentUpdates?.has(id) || (agentUpdates && agentUpdates.size < MAX_TERMINALS))
              agentUpdates.set(id, event)
          }
          return
        }
        if (message.type === 'event') {
          if (this.ready) this.send(message.event)
          return
        }
        if (
          message.type !== 'response' ||
          !Number.isSafeInteger(message.id) ||
          typeof message.ok !== 'boolean'
        ) {
          reason = 'invalid-response'
          socket.destroy()
          return
        }
        const request = this.pending.get(message.id)
        if (!request) {
          const expired = this.expiredAttaches.get(message.id)
          this.expiredAttaches.delete(message.id)
          if (expired && message.ok) void this.request('detach', expired).catch(() => {})
          return
        }
        this.pending.delete(message.id)
        request.cancelDeadline()
        if (message.ok) request.resolve(message.value)
        else request.reject(new Error(message.error || 'Terminal Host 操作失败。'))
      },
      (failure) => {
        reason = failure
      },
    )
  }

  private log(event: string, fields?: Record<string, string | number>): void {
    this.recovery?.log(event, { pid: this.pid ?? 0, ...fields })
  }

  retryConnection(): Promise<void> {
    this.recentDrops = 0
    return this.reconnect()
  }

  reconnect(): Promise<void> {
    if (this.retry) return this.retry
    const recovery = this.recovery
    if (this.stopped || !recovery) return Promise.resolve()
    const previous = this.socket
    if (this.ready) {
      if (!previous?.destroyed) return Promise.resolve()
      // Socket errors may set destroyed before the close handler starts the recovery run.
      return new Promise<void>((resolve) => previous.once('close', () => resolve(this.reconnect())))
    }
    const stopped = () => this.stopped
    const retry = Promise.resolve()
      .then(async () => {
        for (const delay of RECONNECT_DELAYS) {
          if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay))
          if (stopped()) return
          let socket: Socket | undefined
          try {
            socket = await recovery.open()
            if (stopped()) {
              socket.destroy()
              return
            }
            const updates = new Map<string, AgentUpdate>()
            this.bind(socket, updates)
            await this.requestOn(socket, 'hello', [recovery.token, HOST_PROTOCOL], PROBE_TIMEOUT)
            const sessions = await this.requestOn(socket, 'list', [true], PROBE_TIMEOUT)
            if (stopped() || socket.destroyed) throw new Error('Terminal Host 连接已断开。')
            this.ready = true
            this.connectedAt = Date.now()
            this.log('reconnected')
            this.sendAgent({ type: 'connected' })
            for (const session of sessions) {
              if (session.agent) this.sendAgent({ type: 'state', session: session.agent })
            }
            for (const update of updates.values()) this.sendAgent(update)
            updates.clear()
            recovery.notify('connected')
            return
          } catch (error) {
            this.log('reconnect-failed', {
              code: error instanceof HostRequestTimeout ? 'TIMEOUT' : hostErrorCode(error),
            })
            const failedSocket = socket
            if (failedSocket && this.socket === failedSocket)
              await new Promise<void>((resolve) => {
                failedSocket.once('close', resolve)
                failedSocket.destroy()
              })
          }
        }
      })
      .finally(() => {
        this.retry = undefined
        if (!this.stopped && !this.ready) recovery.notify('disconnected')
      })
    this.retry = retry
    recovery.notify('reconnecting')
    return retry
  }

  suspend(): void {
    this.resumeProbeEpoch++
    this.log('suspend')
  }

  async resume(): Promise<void> {
    this.log('resume')
    if (this.stopped || !this.recovery) return
    const socket = this.socket
    if (!this.ready || !socket || socket.destroyed) return this.reconnect()
    const epoch = this.resumeProbeEpoch
    if (this.probingEpoch === epoch) return
    this.probingEpoch = epoch
    const current = () => epoch === this.resumeProbeEpoch && !socket.destroyed && !this.stopped
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await this.requestOn(socket, 'hasLive', [], PROBE_TIMEOUT)
          if (current()) this.recovery.notify('resumed')
          return
        } catch {
          if (!current()) return
        }
      }
      this.log('resume-probe-failed')
      socket.destroy()
    } finally {
      if (this.probingEpoch === epoch) this.probingEpoch = undefined
    }
  }

  request<TMethod extends keyof HostMethods>(
    method: TMethod,
    args: HostMethods[TMethod]['args'],
  ): Promise<HostMethods[TMethod]['value']> {
    const socket = this.socket
    if (!this.ready || !socket || socket.destroyed || this.stopped) {
      return Promise.reject(new Error('Terminal Host 未连接；操作未发送。'))
    }
    const send = () =>
      this.requestOn(socket, method, args, method === 'hello' ? PROBE_TIMEOUT : REQUEST_TIMEOUT)
    if (method !== 'attach') return send()
    // Snapshots can be large; do not refill the shared socket with an entire workspace at once.
    const generation = this.generation
    const result = this.attachmentQueue.then(() => {
      this.assertConnection(generation)
      return send()
    })
    this.attachmentQueue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  // Bootstrap may wait for recovery; only its inventory and idempotent scrollback sync can retry.
  async bootstrapRequest<TMethod extends 'list' | 'setScrollback'>(
    method: TMethod,
    args: HostMethods[TMethod]['args'],
  ): Promise<HostMethods[TMethod]['value']> {
    if (this.connectionState !== 'connected') await this.reconnect()
    const generation = this.connectionGeneration
    try {
      return await this.request(method, args)
    } catch (error) {
      if (this.connectionState === 'connected' && generation === this.generation) throw error
      await this.reconnect()
      return this.request(method, args)
    }
  }

  private async requestOn<TMethod extends keyof HostMethods>(
    socket: Socket,
    method: TMethod,
    args: HostMethods[TMethod]['args'],
    timeoutMs: number,
  ): Promise<HostMethods[TMethod]['value']> {
    const epoch = this.attachmentEpoch
    const id = ++this.nextId
    const terminalId = method === 'close' ? (args as HostMethods['close']['args'])[0] : undefined
    const attachmentId = terminalId ? this.attachments.get(terminalId) : undefined
    // Main requests close only after any required user confirmation.
    if (terminalId) this.send({ type: 'closing', id: terminalId, attachmentId, closing: true })
    const value = await new Promise<unknown>((resolve, reject) => {
      const cancelDeadline = startRequestDeadline(timeoutMs, () => {
        this.pending.delete(id)
        if (method === 'attach') {
          const [options] = args as HostMethods['attach']['args']
          const oldest = this.expiredAttaches.keys().next().value
          if (this.expiredAttaches.size >= MAX_TERMINALS && oldest !== undefined)
            this.expiredAttaches.delete(oldest)
          this.expiredAttaches.set(id, [options.id, options.attachmentId])
        }
        this.log('request-timeout', { method, queuedBytes: socket.writableLength })
        reject(new HostRequestTimeout(`Terminal Host 请求超时：${method}；未自动重试。`))
      })
      this.pending.set(id, { resolve, reject, cancelDeadline })
      const queuedBytes = socket.writableLength
      try {
        sendMessage(socket, { type: 'request', id, method, args })
      } catch (error) {
        this.log('send-failed', { method, queuedBytes, code: hostErrorCode(error) })
        cancelDeadline()
        this.pending.delete(id)
        reject(error)
      }
    }).catch((error) => {
      if (terminalId) this.send({ type: 'closing', id: terminalId, attachmentId, closing: false })
      throw error
    })
    if (method === 'attach') {
      const options = args as HostMethods['attach']['args']
      if (socket.destroyed || this.socket !== socket) throw new Error('Terminal Host 连接已断开。')
      if (epoch !== this.attachmentEpoch) {
        await this.request('detach', [options[0].id, options[0].attachmentId])
        throw new Error('终端视图已断开。')
      }
      this.attachments.set(options[0].id, options[0].attachmentId)
    } else if (method === 'detach') {
      const [candidateId, detachedAttachmentId] = args as HostMethods['detach']['args']
      if (this.attachments.get(candidateId) === detachedAttachmentId)
        this.attachments.delete(candidateId)
    } else if (method === 'close')
      this.attachments.delete((args as HostMethods['close']['args'])[0])
    return value as HostMethods[TMethod]['value']
  }

  async detachAll(): Promise<void> {
    this.generation++
    this.attachmentEpoch++
    await Promise.all(
      [...this.attachments].map(([id, attachmentId]) => this.request('detach', [id, attachmentId])),
    )
  }

  disconnect(): void {
    this.stopped = true
    this.attachmentEpoch++
    this.attachments.clear()
    this.socket?.destroy()
  }
}

interface HostInfo {
  pid: number
  token: string
  version: number
  directory?: string
  started?: string
}

export function hostDirectory(userData: string): string {
  if (isWindows) return join(userData, 'terminal-host')
  const hash = createHash('sha256').update(userData).digest('hex').slice(0, 16)
  return join(tmpdir(), `cota-${process.getuid!()}-${hash}`)
}

async function openHostSocket(endpoint: string): Promise<Socket> {
  const socket = connect(endpoint)
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.destroy()
      reject(new Error('Terminal Host 连接超时。'))
    }, 3000)
    socket.once('connect', () => {
      clearTimeout(timeout)
      socket.removeListener('error', fail)
      resolve()
    })
    const fail = (error: Error) => {
      clearTimeout(timeout)
      reject(error)
    }
    socket.once('error', fail)
  })
  return socket
}

async function openClient(
  directory: string,
  info: HostInfo,
  send: (event: TerminalEvent) => void,
  sendAgent: (event: AgentUpdate) => void,
): Promise<HostClient> {
  const socket = await openHostSocket(hostEndpoint(directory, 'host'))
  const client = new HostClient(socket, send, sendAgent, info.pid)
  try {
    await client.request('hello', [info.token, HOST_PROTOCOL])
    return client
  } catch (error) {
    client.disconnect()
    throw error
  }
}

async function privateHostDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const directoryStat = await lstat(directory)
  if (
    !directoryStat.isDirectory() ||
    (!isWindows &&
      (directoryStat.uid !== process.getuid!() || (directoryStat.mode & 0o777) !== 0o700))
  )
    throw new Error('Terminal Host 目录权限不安全。')
  if (isWindows) {
    // Use .NET directly: inherited PowerShell module paths can break Set-Acl autoloading.
    await promisify(execFile)(
      powershell,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $identity=[Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=[Security.AccessControl.DirectorySecurity]::new(); $acl.SetOwner($identity); $acl.SetAccessRuleProtection($true,$false); $rule=[Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.AddAccessRule($rule); [IO.Directory]::SetAccessControl($env:COTA_PRIVATE_DIRECTORY,$acl)",
      ],
      {
        windowsHide: true,
        timeout: 5000,
        env: { ...process.env, COTA_PRIVATE_DIRECTORY: directory },
      },
    )
  }
}

async function readHostInfo(file: string): Promise<HostInfo | undefined> {
  try {
    const fileStat = await lstat(file)
    if (
      !fileStat.isFile() ||
      (!isWindows && (fileStat.uid !== process.getuid!() || (fileStat.mode & 0o777) !== 0o600)) ||
      fileStat.size > 4096
    )
      throw new Error('Terminal Host 元数据权限或大小无效。')
    const value = JSON.parse(await readFile(file, 'utf8')) as HostInfo
    if (
      !Number.isSafeInteger(value.pid) ||
      value.pid < 1 ||
      typeof value.token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.token) ||
      (value.directory !== undefined &&
        (typeof value.directory !== 'string' || value.directory.includes('\0'))) ||
      (value.started !== undefined &&
        (typeof value.started !== 'string' || !value.started || value.started.length > 64))
    )
      throw new Error('Terminal Host 元数据无效。')
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function removeHostInfo(file: string): Promise<void> {
  await unlink(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

async function hostRuntime(userData: string) {
  const fallback = hostDirectory(userData)
  // Keep POSIX socket paths short, but don't let temp cleanup remove live Host credentials.
  const metadataDirectory = join(userData, 'terminal-host')
  await privateHostDirectory(metadataDirectory)
  const file = join(metadataDirectory, 'runtime.json')
  let info = await readHostInfo(file)
  const directory = info?.directory ?? fallback
  if (
    directory !== fallback &&
    (isWindows ||
      !isAbsolute(directory) ||
      normalize(directory) !== directory ||
      basename(directory) !== basename(fallback))
  )
    throw new Error('Terminal Host 端点目录无效。')
  if (metadataDirectory !== directory) await privateHostDirectory(directory)
  if (metadataDirectory !== directory) {
    const legacy = join(directory, 'runtime.json')
    const previous = await readHostInfo(legacy)
    if (previous) {
      if (!info) {
        // The profile and temp directory can be on different filesystems.
        await copyFile(legacy, file, constants.COPYFILE_EXCL)
        info = previous
      } else if (
        info.pid !== previous.pid ||
        info.token !== previous.token ||
        info.version !== previous.version
      ) {
        throw new Error('Terminal Host 元数据冲突，未终止或替换后台进程。')
      }
      await removeHostInfo(legacy)
    }
  }
  return { directory, file, info }
}

async function hostStarted(pid: number): Promise<string | undefined> {
  if (process.platform === 'darwin') return macProcessIdentity(pid)?.started
  return (await readProcessSnapshot()).find((row) => row.pid === pid)?.started || undefined
}

async function hostRunning(info: HostInfo): Promise<boolean> {
  try {
    process.kill(info.pid, 0)
    if (!info.started) return true
    const started = await hostStarted(info.pid)
    if (!started) {
      process.kill(info.pid, 0)
      throw new Error('无法确认 Terminal Host 进程的启动身份。')
    }
    return started === info.started
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    return false
  }
}

async function assertInactiveHostEndpoints(directory: string): Promise<void> {
  for (const name of ['host', 'agent'] as const) {
    try {
      const socket = await openHostSocket(hostEndpoint(directory, name))
      socket.destroy()
    } catch (error) {
      if (['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || '')) continue
      throw error
    }
    throw new Error('Terminal Host 元数据已过期，但端点仍在监听；未清理未知后台。')
  }
}

async function rememberHostIdentity(
  file: string,
  directory: string,
  info: HostInfo,
): Promise<void> {
  if (info.started && info.directory) return
  const started = info.started ?? (await hostStarted(info.pid))
  if (!started) return
  const current = await readHostInfo(file)
  if (current?.pid === info.pid && current.token === info.token && current.version === info.version)
    await writePrivate(file, JSON.stringify({ ...info, directory, started }))
}

// A failed tree cleanup may have orphaned children; a dead root alone cannot prove success.
const incompleteHostCleanup = new Set<string>()

export async function forceStopTerminalHost(userData: string): Promise<void> {
  const { directory, file, info } = await hostRuntime(userData)
  if (!info) {
    if (incompleteHostCleanup.has(directory))
      throw new Error('后台任务曾清理失败，无法确认残留进程已结束；应用暂未关闭。')
    if (!isWindows)
      for (const name of ['host', 'agent'] as const) {
        try {
          await lstat(hostEndpoint(directory, name))
          throw new Error('Terminal Host 缺少元数据，无法安全确认后台进程；应用暂未关闭。')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    return
  }
  if (info.pid <= 1 || info.pid === process.pid) throw new Error('Terminal Host 进程标识无效。')
  const running = await hostRunning(info)
  if (!running && incompleteHostCleanup.has(directory))
    throw new Error('后台任务曾清理失败，无法确认残留进程已结束；应用暂未关闭。')
  if (!running && info.started) await assertInactiveHostEndpoints(directory)
  if (running) {
    // Verify the exact executable and Host entrypoint before trusting a possibly reused PID.
    const { stdout } = isWindows
      ? await promisify(execFile)(
          powershell,
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $env:COTA_HOST_PID)).CommandLine",
          ],
          {
            windowsHide: true,
            timeout: 5000,
            env: { ...process.env, COTA_HOST_PID: String(info.pid) },
          },
        )
      : await promisify(execFile)('/bin/ps', ['-p', String(info.pid), '-o', 'command='], {
          timeout: 2000,
        })
    const script = join(__dirname, 'host.js')
    const commands = isWindows
      ? [
          `${process.execPath} ${script}`,
          `"${process.execPath}" ${script}`,
          `${process.execPath} "${script}"`,
          `"${process.execPath}" "${script}"`,
        ].map((command) => command.toLowerCase())
      : [`${process.execPath} ${script}`]
    if (!commands.includes(isWindows ? stdout.trim().toLowerCase() : stdout.trim()))
      throw new Error('Terminal Host 进程身份不匹配，未终止未知进程；应用暂未关闭。')
    if (info.started && !(await hostRunning(info)))
      throw new Error('Terminal Host 已变化，应用暂未关闭，请重试。')
    incompleteHostCleanup.add(directory)
    await stopProcessTree(info.pid)
    if (await hostRunning(info)) throw new Error('Terminal Host 尚未结束；应用暂未关闭，请重试。')
    incompleteHostCleanup.delete(directory)
  }
  const current = await readHostInfo(file)
  if (current && (current.pid !== info.pid || current.token !== info.token))
    throw new Error('Terminal Host 已变化，应用暂未关闭，请重试。')
  await removeEndpoint(hostEndpoint(directory, 'host'))
  await removeEndpoint(hostEndpoint(directory, 'agent'))
  await removeHostInfo(file)
}

export async function connectTerminalHost(
  userData: string,
  send: (event: TerminalEvent) => void,
  sendAgent: (event: AgentUpdate) => void = () => {},
  notify?: (event: TerminalHostEvent) => void,
): Promise<HostClient> {
  const { directory, file, info } = await hostRuntime(userData)
  const log = hostDiagnostics(join(userData, 'terminal-host', 'client.log'))
  const enableRecovery = (client: HostClient, expected: HostInfo) => {
    if (!notify) return client
    client.enableRecovery({
      token: expected.token,
      log,
      notify,
      open: async () => {
        const current = await readHostInfo(file)
        if (
          !current ||
          current.pid !== expected.pid ||
          current.token !== expected.token ||
          current.version !== expected.version ||
          (current.directory ?? directory) !== directory ||
          !(await hostRunning({ ...expected, started: expected.started ?? current.started }))
        )
          throw Object.assign(new Error('原 Terminal Host 身份无法确认。'), {
            code: 'HOST_IDENTITY',
          })
        // Do not call the startup path here: it can remove endpoints and spawn a replacement.
        return openHostSocket(hostEndpoint(directory, 'host'))
      },
    })
    return client
  }
  if (info) {
    if (info.version === HOST_PROTOCOL) {
      try {
        const client = await openClient(directory, info, send, sendAgent)
        await rememberHostIdentity(file, directory, info).catch((error) =>
          console.warn('无法更新 Terminal Host 重连元数据。', error),
        )
        return enableRecovery(client, info)
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || ''))
          throw error
      }
    }
    if (await hostRunning(info))
      throw new Error(
        info.version !== HOST_PROTOCOL
          ? 'Terminal Host 协议版本不兼容，请先结束旧会话。'
          : 'Terminal Host 仍在运行但暂不可连接；请稍后重试，不会重建或终止已有会话。',
      )
    if (incompleteHostCleanup.has(directory))
      throw new Error('后台任务曾清理失败，无法确认残留进程已结束；未重建会话。')
    if (info.started) await assertInactiveHostEndpoints(directory)
    await unlink(join(directory, 'host.sock')).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    await unlink(join(directory, 'agent.sock')).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    await unlink(file)
  }
  for (const endpoint of ['host.sock', 'agent.sock']) {
    try {
      await lstat(join(directory, endpoint))
      throw new Error('Terminal Host 端点存在但缺少元数据；不会覆盖未知的会话。')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const token = randomBytes(32).toString('hex')
  // shortcut: uses the current Electron runtime; signed stable Helper packaging is required before cross-update survival.
  const child = spawn(process.execPath, [join(__dirname, 'host.js')], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      COTA_HOST_DIRECTORY: directory,
      COTA_HOST_TOKEN: token,
      COTA_HOST_LOG_FILE: join(userData, 'terminal-host', 'server.log'),
    },
  })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  child.unref()
  const spawned: HostInfo = { pid: child.pid!, token, version: HOST_PROTOCOL, directory }
  try {
    spawned.started = await hostStarted(spawned.pid)
    if (!spawned.started) throw new Error('无法确认新 Terminal Host 的启动身份。')
    await writeFile(file, JSON.stringify(spawned), { mode: 0o600, flag: 'wx' })
  } catch (error) {
    child.kill('SIGTERM')
    throw error
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      return enableRecovery(await openClient(directory, spawned, send, sendAgent), spawned)
    } catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || ''))
        throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  throw new Error('Terminal Host 启动失败；未重建已有会话。')
}
