import { createServer } from 'node:net'
import type { Socket } from 'node:net'
import { hostEndpoint, protectEndpoint, removeEndpoint } from '../system/platform'
import { timingSafeEqual } from 'node:crypto'
import { TerminalManager } from '../terminal/manager'
import { startAgentEventServer } from '../agents/runtime/event-server'
import { HOST_PROTOCOL, readMessages, sendMessage } from './host-protocol'
import type { HostMessage, HostMethods, ResolvedTerminalCreate } from './host-protocol'
import { absolutePath, terminalId } from '../validation'
import type { AttachTerminal, WorkspaceTarget } from '../../shared/contracts'
import { hostErrorCode } from './host-diagnostics'
import type { HostDiagnostic } from './host-diagnostics'

export async function startHost(
  directory: string,
  token: string,
  onStopped = () => {},
  log: HostDiagnostic = () => {},
  buildId?: string,
) {
  const send = (socket: Socket, message: HostMessage) => {
    const queuedBytes = socket.writableLength
    try {
      sendMessage(socket, message)
    } catch (error) {
      log('send-failed', { type: message.type, queuedBytes, code: hostErrorCode(error) })
      throw error
    }
  }
  const clients = new Map<Socket, Map<string, string>>()
  const authenticatedClients = new Set<Socket>()
  const agentPath = hostEndpoint(directory, 'agent')
  const manager = new TerminalManager(
    (event) => {
      const detached = event.type === 'error' && event.viewDetached
      if (detached) log('terminal-view-render-timeout')
      for (const [socket, attachments] of clients) {
        if (attachments.get(event.id) !== event.attachmentId) continue
        if (detached) attachments.delete(event.id)
        try {
          send(socket, { type: 'event', event })
        } catch {
          socket.destroy()
        }
      }
    },
    (event) => {
      for (const socket of authenticatedClients) {
        try {
          send(socket, { type: 'agent', event })
        } catch {
          socket.destroy()
        }
      }
    },
    agentPath,
  )
  const agentServer = await startAgentEventServer(
    agentPath,
    manager.agents,
    (value, channel) => manager.receiveAgentEvent(value, channel),
    (value) => manager.authenticManagedEvent(value),
  )
  const socketPath = hostEndpoint(directory, 'host')
  const server = createServer((socket) => {
    const attachments = new Map<string, string>()
    clients.set(socket, attachments)
    let authenticated = false
    const authTimer = setTimeout(() => socket.destroy(), 5000)
    socket.on('error', (error) => {
      log('socket-error', { code: hostErrorCode(error) })
      socket.destroy()
    })
    socket.on('close', () => {
      clearTimeout(authTimer)
      for (const [id, attachmentId] of attachments) manager.detach(id, attachmentId)
      clients.delete(socket)
      authenticatedClients.delete(socket)
    })
    const dispatch = async (method: keyof HostMethods, args: unknown[]) => {
      switch (method) {
        case 'list':
          if (args[0] !== undefined && typeof args[0] !== 'boolean')
            throw new Error('终端列表选项无效。')
          return manager.list(args[0])
        case 'processRoots':
          return manager.processRoots()
        case 'create':
          return manager.create(args[0] as ResolvedTerminalCreate, args[1])
        case 'attach': {
          const value = await manager.attach(args[0])
          const attachmentId = terminalId((args[0] as AttachTerminal).attachmentId)
          if (socket.destroyed) manager.detach(value.id, attachmentId)
          else attachments.set(value.id, attachmentId)
          return value
        }
        case 'detach': {
          const id = terminalId(args[0]),
            attachmentId = terminalId(args[1])
          if (attachments.get(id) === attachmentId) {
            manager.detach(id, attachmentId)
            attachments.delete(id)
          }
          return
        }
        case 'write':
          return manager.write(terminalId(args[0]), args[1], args[2])
        case 'resize':
          return manager.resize(terminalId(args[0]), args[1] as number, args[2] as number)
        case 'setScrollback':
          return manager.setScrollback(args[0])
        case 'readAgent':
          if (!Number.isSafeInteger(args[2]) || Number(args[2]) < 0)
            throw new Error('Agent 状态版本无效。')
          return manager.agents.read(terminalId(args[0]), terminalId(args[1]), Number(args[2]))
        case 'acknowledge':
          return manager.acknowledge(terminalId(args[0]), terminalId(args[1]), args[2])
        case 'close':
          return manager.close(terminalId(args[0]))
        case 'stopService':
          return manager.stopService(terminalId(args[0]))
        case 'needsCloseConfirmation':
          return manager.needsCloseConfirmation(terminalId(args[0]))
        case 'closeProject':
          return manager.closeProject(absolutePath(args[0]))
        case 'closeWorkspace':
          return manager.closeWorkspace(args[0] as WorkspaceTarget)
        case 'hasLive':
          return manager.hasLive()
        case 'shutdown':
          return manager.shutdown()
        case 'shutdownIfIdle':
          return authenticatedClients.size === 1 && manager.shutdownIfIdle()
        default:
          throw new Error('未知的终端 Host 操作。')
      }
    }
    readMessages(
      socket,
      (message: HostMessage) => {
        if (
          message.type !== 'request' ||
          !Number.isSafeInteger(message.id) ||
          !Array.isArray(message.args)
        ) {
          socket.destroy()
          return
        }
        const request = message
        void (async () => {
          let retire = false
          try {
            let value: unknown
            if (!authenticated) {
              const candidate = request.args[0]
              if (
                request.method !== 'hello' ||
                request.args[1] !== HOST_PROTOCOL ||
                typeof candidate !== 'string' ||
                Buffer.byteLength(candidate) !== Buffer.byteLength(token) ||
                !timingSafeEqual(Buffer.from(candidate), Buffer.from(token))
              ) {
                socket.destroy()
                return
              }
              authenticated = true
              authenticatedClients.add(socket)
              clearTimeout(authTimer)
              value = { buildId, capabilities: ['shutdownIfIdle'] }
            } else {
              value = await dispatch(request.method, request.args)
              retire =
                request.method === 'shutdown' ||
                (request.method === 'shutdownIfIdle' && value === true)
            }
            send(socket, { type: 'response', id: request.id, ok: true, value })
          } catch (error) {
            if (
              request.method === 'attach' &&
              request.args[0] &&
              typeof request.args[0] === 'object'
            ) {
              const options = request.args[0] as AttachTerminal
              if (attachments.get(options.id) === options.attachmentId) {
                manager.detach(options.id, options.attachmentId)
                attachments.delete(options.id)
              }
            }
            try {
              send(socket, {
                type: 'response',
                id: request.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              })
            } catch {
              socket.destroy()
            }
          } finally {
            if (retire) void stop()
          }
        })()
      },
      (reason) => log('invalid-frame', { reason }),
    )
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    await protectEndpoint(socketPath)
  } catch (error) {
    if (server.listening) server.close()
    await agentServer.stop()
    throw error
  }
  let stopping: Promise<void> | undefined
  function stop(): Promise<void> {
    return (stopping ||= stopServers())
  }
  async function stopServers() {
    await agentServer.stop()
    for (const socket of clients.keys()) socket.end()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await removeEndpoint(socketPath)
    onStopped()
  }
  return { manager, stop }
}
