import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { HOST_BUILD_ID, HOST_PROTOCOL, readMessages, sendMessage } from './host-protocol'
import type { HostMethods } from './host-protocol'
import { packagedHostPaths } from './host-build'
import type { HostBuild, HostBuildStore } from './host-build'
import type { AgentUpdate, TerminalEvent, TerminalHostEvent } from '../../shared/contracts'
import { MAX_TERMINALS } from '../../shared/contracts'
import { hostDiagnostics, hostErrorCode } from './host-diagnostics'
import type { HostDiagnostic } from './host-diagnostics'
import { hostEndpoint, isWindows, powershell, removeEndpoint } from '../system/platform'
import { stopProcessTree } from '../system/process-tree'
import { macProcessIdentity } from '../system/mac-process-identity'
import { readProcessSnapshot } from '../system/process-snapshot'
import { appConfigDirectory, daemonDataDirectory } from '../app/paths'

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
class HostLaunchUnverified extends Error {}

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
  private retiring = false
  private upgrade: ((generation: number) => Promise<number>) | undefined
  private upgrading: Promise<number> | undefined
  private hello: unknown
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
    private hostPid?: number,
  ) {
    this.bind(socket)
  }

  get pid(): number | undefined {
    return this.hostPid
  }

  get buildId(): string | undefined {
    const info = this.hello as { buildId?: unknown } | undefined
    return typeof info?.buildId === 'string' && HOST_BUILD_ID.test(info.buildId)
      ? info.buildId
      : undefined
  }

  get canRetire(): boolean {
    const info = this.hello as { capabilities?: unknown } | undefined
    return Array.isArray(info?.capabilities) && info.capabilities.includes('shutdownIfIdle')
  }

  async authenticate(info: HostInfo, buildId?: string): Promise<void> {
    const socket = this.socket!
    this.hello = await this.requestOn(socket, 'hello', [info.token, HOST_PROTOCOL], PROBE_TIMEOUT)
    if (this.stopped || socket.destroyed) throw new Error('Terminal Host 连接已断开。')
    if (buildId && this.buildId !== buildId) throw new Error('Terminal Host 构建标识不匹配。')
  }

  setUpgrade(upgrade: (generation: number) => Promise<number>): void {
    this.upgrade = upgrade
  }

  prepareUpgrade(): Promise<number> {
    if (this.upgrading) return this.upgrading
    const upgrade = this.upgrade
    if (!upgrade || !this.canRetire || !this.buildId)
      return Promise.resolve(this.connectionGeneration)
    const generation = this.connectionGeneration
    this.upgrading = Promise.resolve()
      .then(() => {
        this.assertConnection(generation)
        return upgrade(generation)
      })
      .finally(() => {
        this.upgrading = undefined
      })
    return this.upgrading
  }

  async retireIdle(generation: number, replace: () => Promise<void>): Promise<void> {
    this.assertConnection(generation)
    const socket = this.socket!
    this.retiring = true
    let retired = false
    try {
      const result: unknown = await this.requestOn(socket, 'shutdownIfIdle', [], PROBE_TIMEOUT)
      if (result === false) return
      if (result !== true) throw new Error('Terminal Host 退出结果未知，未切换版本。')
      retired = true
      this.ready = false
      await replace()
    } finally {
      this.retiring = false
      if (!this.stopped && this.connectionState !== 'connected') {
        if (retired) this.recovery?.notify('disconnected')
        else void this.reconnect()
      }
    }
  }

  async adopt(socket: Socket, info: HostInfo, buildId?: string): Promise<void> {
    // No requests may survive an intentional handover to a different Host identity.
    if (this.socket) await closeSocket(this.socket)
    if (this.stopped) {
      socket.destroy()
      throw new Error('Terminal Host 客户端已关闭。')
    }
    this.ready = false
    this.hostPid = info.pid
    this.bind(socket)
    try {
      await this.authenticate(info, buildId)
      this.connectedAt = Date.now()
      this.recentDrops = 0
      this.ready = true
    } catch (error) {
      await closeSocket(socket)
      throw error
    }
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
      if (!wasReady || this.retiring) return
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
    if (this.stopped || this.retiring || !recovery) return Promise.resolve()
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
            this.hello = await this.requestOn(
              socket,
              'hello',
              [recovery.token, HOST_PROTOCOL],
              PROBE_TIMEOUT,
            )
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
    if (this.stopped || this.retiring || !this.recovery) return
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
    if (method === 'create' && this.upgrade && this.canRetire && this.buildId)
      return this.requestAfterUpgrade(method, args)
    return this.requestReady(method, args)
  }

  private async requestAfterUpgrade<TMethod extends keyof HostMethods>(
    method: TMethod,
    args: HostMethods[TMethod]['args'],
  ): Promise<HostMethods[TMethod]['value']> {
    this.assertConnection(await this.prepareUpgrade())
    return this.requestReady(method, args)
  }

  private requestReady<TMethod extends keyof HostMethods>(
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
    if (this.upgrading) await this.upgrading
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
  directory: string
  started?: string
  buildId?: string
}

function hostProfileId(userData: string): string {
  return createHash('sha256').update(userData).digest('hex').slice(0, 16)
}

function configHostDirectory(userData: string, configDirectory: string): string {
  return join(configDirectory, 'daemon', hostProfileId(userData))
}

function hostSocketPathFits(directory: string): boolean {
  // macOS sun_path has 104 bytes including the terminator; agent.sock is the longer filename.
  return isWindows || Buffer.byteLength(hostEndpoint(directory, 'agent')) < 104
}

export function hostDirectory(
  userData: string,
  configDirectory = appConfigDirectory(true),
): string {
  const preferred = daemonDataDirectory(userData)
  return hostSocketPathFits(preferred) ? preferred : configHostDirectory(userData, configDirectory)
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

async function closeSocket(socket: Socket): Promise<void> {
  if (socket.closed) return
  await new Promise<void>((resolve) => {
    socket.once('close', resolve)
    socket.destroy()
  })
}

async function openClient(
  directory: string,
  info: HostInfo,
  send: (event: TerminalEvent) => void,
  sendAgent: (event: AgentUpdate) => void,
  buildId?: string,
): Promise<HostClient> {
  const socket = await openHostSocket(hostEndpoint(directory, 'host'))
  const client = new HostClient(socket, send, sendAgent, info.pid)
  try {
    await client.authenticate(info, buildId)
    return client
  } catch (error) {
    client.disconnect()
    await closeSocket(socket)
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

async function privateHostEndpointDirectory(
  directory: string,
  configDirectory: string,
): Promise<void> {
  if (!hostSocketPathFits(directory))
    throw new Error(
      'Terminal Host 的 Unix socket 路径过长；请将应用资料目录或配置目录移到更短的路径。',
    )
  if (!isWindows && dirname(directory) === join(configDirectory, 'daemon')) {
    await privateHostDirectory(configDirectory)
    await privateHostDirectory(dirname(directory))
  }
  await privateHostDirectory(directory)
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
      (value.buildId !== undefined &&
        (typeof value.buildId !== 'string' || !HOST_BUILD_ID.test(value.buildId))) ||
      typeof value.directory !== 'string' ||
      value.directory.includes('\0') ||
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

async function hostRuntime(userData: string, configDirectory: string) {
  const data = daemonDataDirectory(userData)
  const preferred = hostDirectory(userData, configDirectory)
  await privateHostDirectory(data)
  const file = join(data, 'runtime.json')
  const info = await readHostInfo(file)
  const directory = info?.directory ?? preferred
  if (directory !== data) {
    if (isWindows || directory !== configHostDirectory(userData, configDirectory))
      throw new Error('Terminal Host 端点目录无效。')
    if (info) await privateHostEndpointDirectory(directory, configDirectory)
  }
  return { directory, preferred, file, info }
}

async function assertNoHostEndpoints(directory: string): Promise<void> {
  for (const name of ['host', 'agent'] as const) {
    try {
      await lstat(join(directory, `${name}.sock`))
      throw new Error('Terminal Host 端点存在但缺少元数据；不会覆盖未知的会话。')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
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

// A failed tree cleanup may have orphaned children; a dead root alone cannot prove success.
const incompleteHostCleanup = new Set<string>()

export async function forceStopTerminalHost(
  userData: string,
  configDirectory = appConfigDirectory(true),
): Promise<void> {
  const { directory, file, info } = await hostRuntime(userData, configDirectory)
  if (!info) {
    if (incompleteHostCleanup.has(directory))
      throw new Error('后台任务曾清理失败，无法确认残留进程已结束；应用暂未关闭。')
    if (!isWindows) await assertNoHostEndpoints(directory)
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
    const executable = info.buildId
      ? packagedHostPaths(userData, info.buildId)
      : {
          command: process.execPath,
          entry: join(__dirname, 'host.js'),
        }
    const { command, entry: script } = executable
    const commands = isWindows
      ? [
          `${command} ${script}`,
          `"${command}" ${script}`,
          `${command} "${script}"`,
          `"${command}" "${script}"`,
        ].map((value) => value.toLowerCase())
      : [`${command} ${script}`]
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

async function clearDeadHost(directory: string, file: string, info: HostInfo): Promise<void> {
  if (incompleteHostCleanup.has(directory))
    throw new Error('后台任务曾清理失败，无法确认残留进程已结束；未重建会话。')
  if (info.started) await assertInactiveHostEndpoints(directory)
  const current = await readHostInfo(file)
  if (current?.pid !== info.pid || current.token !== info.token)
    throw new Error('Terminal Host 已变化，未切换版本。')
  await removeEndpoint(hostEndpoint(directory, 'host'))
  await removeEndpoint(hostEndpoint(directory, 'agent'))
  await removeHostInfo(file)
}

async function waitForHostExit(info: HostInfo): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (!(await hostRunning(info))) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('Terminal Host 未确认退出，未切换版本。')
}

async function launchHost(
  userData: string,
  configDirectory: string,
  directory: string,
  file: string,
  build: HostBuild | undefined,
  connectInstance: (info: HostInfo, buildId?: string) => Promise<HostClient>,
): Promise<{ client: HostClient; info: HostInfo }> {
  if (!isWindows) await privateHostEndpointDirectory(directory, configDirectory)
  await assertNoHostEndpoints(directory)
  const token = randomBytes(32).toString('hex')
  const child = spawn(
    build?.command ?? process.execPath,
    [build?.entry ?? join(__dirname, 'host.js')],
    {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        COTA_HOST_DIRECTORY: directory,
        COTA_HOST_TOKEN: token,
        COTA_HOST_LOG_FILE: join(daemonDataDirectory(userData), 'server.log'),
        COTA_HOST_BUILD_ID: build?.id,
      },
    },
  )
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  child.unref()
  const info: HostInfo = {
    pid: child.pid!,
    token,
    version: HOST_PROTOCOL,
    directory,
    buildId: build?.id,
  }
  let published = false
  try {
    info.started = await hostStarted(info.pid)
    if (!info.started) throw new Error('无法确认新 Terminal Host 的启动身份。')
    await writeFile(file, JSON.stringify(info), { mode: 0o600, flag: 'wx' })
    published = true
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        return { client: await connectInstance(info, build?.id), info }
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || ''))
          throw error
        if (child.exitCode !== null || child.signalCode !== null) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    throw new Error('Terminal Host 启动失败；未重建已有会话。')
  } catch (error) {
    try {
      // This child has never been admitted by this client. Do not stop a peer or an incumbent.
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      await waitForHostExit(info)
      if (published) await clearDeadHost(directory, file, info)
      else await assertInactiveHostEndpoints(directory)
    } catch (cause) {
      throw new HostLaunchUnverified('无法确认启动失败的 Terminal Host 已退出；未切换版本。', {
        cause,
      })
    }
    throw error
  }
}

export async function connectTerminalHost(
  userData: string,
  send: (event: TerminalEvent) => void,
  sendAgent: (event: AgentUpdate) => void = () => {},
  notify?: (event: TerminalHostEvent) => void,
  builds?: HostBuildStore,
  configDirectory = appConfigDirectory(true),
): Promise<HostClient> {
  const { directory, preferred, file, info } = await hostRuntime(userData, configDirectory)
  const log = hostDiagnostics(join(daemonDataDirectory(userData), 'client.log'))
  const enableRecovery = (client: HostClient, expected: HostInfo) => {
    if (!notify) return
    const endpointDirectory = expected.directory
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
          current.directory !== endpointDirectory ||
          !(await hostRunning({ ...expected, started: expected.started ?? current.started }))
        )
          throw Object.assign(new Error('原 Terminal Host 身份无法确认。'), {
            code: 'HOST_IDENTITY',
          })
        // Reconnection never starts a replacement or changes Host identity.
        return openHostSocket(hostEndpoint(endpointDirectory, 'host'))
      },
    })
  }
  let failedBuild: string | undefined
  const start = async (
    candidate: HostBuild | undefined,
    previous: HostBuild | undefined,
    client?: HostClient,
  ) => {
    const connectInstance = async (instance: HostInfo, buildId?: string) => {
      if (!client) return openClient(preferred, instance, send, sendAgent, buildId)
      await client.adopt(await openHostSocket(hostEndpoint(preferred, 'host')), instance, buildId)
      return client
    }
    let selected = candidate
    const launch = (build: HostBuild | undefined) =>
      launchHost(userData, configDirectory, preferred, file, build, connectInstance)
    let running: Awaited<ReturnType<typeof launchHost>>
    try {
      running = await launch(selected)
    } catch (error) {
      if (
        error instanceof HostLaunchUnverified ||
        !selected ||
        !previous ||
        selected.id === previous.id ||
        (await readHostInfo(file))
      )
        throw error
      failedBuild = selected.id
      log('build-fallback', { buildId: selected.id, code: hostErrorCode(error) })
      selected = previous
      running = await launch(selected)
    }
    if (selected) {
      await builds
        ?.remember(selected, selected.id === candidate?.id ? previous : candidate)
        .catch((error) => console.warn('无法保存 Terminal Host 构建记录。', error))
    }
    return running
  }
  const configure = (client: HostClient, initial: HostInfo) => {
    let active = initial
    enableRecovery(client, active)
    if (!builds) return
    client.setUpgrade(async (generation) => {
      if (!active.started) return generation
      let next: HostBuild
      let previous: HostBuild | undefined
      try {
        const id = await builds.currentId()
        if ((id === client.buildId && active.directory === preferred) || id === failedBuild)
          return generation
        // Avoid copying while the old Host already reports retained panes. This is not a safety check.
        if ((await client.request('list', [true])).length) return generation
        if (active.directory !== preferred) {
          await privateHostEndpointDirectory(preferred, configDirectory)
          await assertNoHostEndpoints(preferred)
        }
        next = await builds.prepare()
        previous = (await builds.existing(active.buildId)) ?? (await builds.lastGood())
      } catch (error) {
        log('build-prepare-failed', { code: hostErrorCode(error) })
        return generation
      }
      let result = generation
      await client.retireIdle(generation, async () => {
        await waitForHostExit(active)
        await clearDeadHost(active.directory, file, active)
        const running = await start(next, previous, client)
        active = running.info
        enableRecovery(client, active)
        result = client.connectionGeneration
      })
      return result
    })
  }

  if (info) {
    if (info.version === HOST_PROTOCOL) {
      let client: HostClient | undefined
      try {
        client = await openClient(directory, info, send, sendAgent, info.buildId)
      } catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || ''))
          throw error
      }
      if (client) {
        configure(client, info)
        try {
          await client.prepareUpgrade()
        } catch (error) {
          if (client.connectionState === 'disconnected') {
            client.disconnect()
            throw error
          }
          log('build-upgrade-deferred', { code: hostErrorCode(error) })
        }
        return client
      }
    }
    if (await hostRunning(info))
      throw new Error(
        info.version !== HOST_PROTOCOL
          ? 'Terminal Host 协议版本不兼容，请先结束旧会话。'
          : 'Terminal Host 仍在运行但暂不可连接；请稍后重试，不会重建或终止已有会话。',
      )
    await clearDeadHost(directory, file, info)
  }
  const previous = builds ? await builds.lastGood() : undefined
  const candidate = builds
    ? await builds.prepare().catch((error) => {
        if (!previous) throw error
        log('build-prepare-failed', { code: hostErrorCode(error) })
        return previous
      })
    : undefined
  const running = await start(candidate, previous)
  configure(running.client, running.info)
  return running.client
}
