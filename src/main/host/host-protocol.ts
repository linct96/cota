import type { Socket } from 'node:net'
import type {
  AgentUpdate,
  AttachTerminal,
  CreateTerminal,
  Preferences,
  TerminalAttachment,
  TerminalBinding,
  TerminalEvent,
  TerminalSession,
  WorkspaceTarget,
} from '../../shared/contracts'

import type { TerminalProcessRoot } from '../../shared/workspace-ports'
import type { HostAgentCliCache } from '../../shared/agent-cli'

export const HOST_PROTOCOL = 1

export type HostHello = { buildId?: string; capabilities?: string[] }
export const HOST_BUILD_ID = /^[a-f0-9]{64}$/

export type HostTerminalPreferences = Pick<
  Preferences,
  'shellPath' | 'scrollback' | 'quickCommands'
>
export type ResolvedTerminalCreate = CreateTerminal &
  TerminalBinding & { agentCliCache?: HostAgentCliCache }
export interface ResolvedTerminalAttach extends AttachTerminal, TerminalBinding {}
export const MAX_FRAME = 64 * 1024 * 1024

export interface HostMethods {
  // The original protocol-1 Host replies without a value.
  hello: { args: [token: string, version: number]; value: HostHello | undefined }
  list: { args: [includeCreating?: boolean]; value: TerminalSession[] }
  processRoots: { args: []; value: TerminalProcessRoot[] }
  create: { args: [ResolvedTerminalCreate, HostTerminalPreferences]; value: void }
  attach: { args: [ResolvedTerminalAttach]; value: TerminalAttachment }
  detach: { args: [string, string]; value: void }
  write: { args: [id: string, data: string, encoding?: 'utf8' | 'binary']; value: void }
  resize: { args: [string, number, number]; value: void }
  setScrollback: { args: [number]; value: void }
  readAgent: { args: [string, string, number]; value: void }
  acknowledge: { args: [string, string, number]; value: void }
  close: { args: [string]; value: void }
  stopService: { args: [string]; value: void }
  needsCloseConfirmation: { args: [string]; value: boolean }
  closeProject: { args: [string]; value: void }
  closeWorkspace: { args: [WorkspaceTarget]; value: void }
  hasLive: { args: []; value: boolean }
  shutdown: { args: []; value: void }
  shutdownIfIdle: { args: []; value: boolean }
}

export type HostMessage =
  | { type: 'request'; id: number; method: keyof HostMethods; args: unknown[] }
  | { type: 'response'; id: number; ok: boolean; value?: unknown; error?: string }
  | { type: 'event'; event: TerminalEvent }
  | { type: 'agent'; event: AgentUpdate }

export function sendMessage(socket: Socket, value: HostMessage): void {
  const frame = `${JSON.stringify(value)}\n`
  if (Buffer.byteLength(frame) > MAX_FRAME) throw new Error('终端快照过大，无法传输。')
  if (socket.destroyed) throw Object.assign(new Error('终端连接已断开。'), { code: 'CLOSED' })
  if (socket.writableLength > 2 * 1024 * 1024) {
    socket.destroy()
    throw Object.assign(new Error('终端接收过慢，连接已断开。'), { code: 'BACKLOG' })
  }
  socket.write(frame)
}

export function readMessages(
  socket: Socket,
  receive: (value: HostMessage) => void,
  invalid: (reason: string) => void = () => {},
): void {
  const rejectFrame = (reason: string) => {
    invalid(reason)
    socket.destroy()
  }
  let chunks: Buffer[] = []
  let size = 0
  socket.on('data', (chunk: Buffer) => {
    let start = 0
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const part = chunk.subarray(start, end)
      size += part.length
      if (size > MAX_FRAME) return rejectFrame('oversized-frame')
      chunks.push(part)
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
        if (!value || typeof value !== 'object' || !('type' in value))
          throw new Error('协议消息无效。')
        receive(value as HostMessage)
      } catch {
        return rejectFrame('invalid-frame')
      }
      chunks = []
      size = 0
      start = end + 1
    }
    const part = chunk.subarray(start)
    if (part.length) chunks.push(part)
    size += part.length
    if (size > MAX_FRAME) rejectFrame('oversized-frame')
  })
}
