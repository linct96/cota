import type { TerminalEvent } from '../../shared/contracts'
import type { Session } from './session'

export const RENDER_ACK_TIMEOUT_MS = 8_000

export function flow(session: Session): void {
  if (session.exited || !session.child) return
  if (!session.paused && (session.parsing >= 131072 || session.inFlight >= 131072)) {
    session.paused = true
    session.child.pause()
  } else if (session.paused && session.parsing < 65536 && session.inFlight < 65536) {
    session.paused = false
    session.child.resume()
  }
}
export function detachView(session: Session): void {
  session.attachmentId = undefined
  if (session.timer) clearTimeout(session.timer)
  if (session.renderTimer) clearTimeout(session.renderTimer)
  session.timer = undefined
  session.renderTimer = undefined
  session.pending = []
  session.inFlight = 0
  flow(session)
}

export function watchRenderProgress(session: Session, send: (event: TerminalEvent) => void): void {
  if (session.renderTimer) clearTimeout(session.renderTimer)
  session.renderTimer = undefined
  const { attachmentId, id } = session
  if (!attachmentId || !session.inFlight) return
  session.renderTimer = setTimeout(() => {
    if (session.attachmentId !== attachmentId) return
    // Keep parsing output in the headless screen, even when a renderer stops consuming it.
    detachView(session)
    send({
      type: 'error',
      id,
      attachmentId,
      viewDetached: true,
      error: '终端视图渲染超时；后台会话仍可重连。',
    })
  }, RENDER_ACK_TIMEOUT_MS)
  session.renderTimer.unref()
}

export function flush(session: Session, send: (event: TerminalEvent) => void): void {
  if (session.timer) clearTimeout(session.timer)
  session.timer = undefined
  const data = session.pending.join('')
  session.pending = []
  if (!data || !session.attachmentId) return
  // More output isn't progress; only the renderer acknowledging it extends the deadline.
  if (!session.renderTimer) watchRenderProgress(session, send)
  send({ type: 'data', id: session.id, attachmentId: session.attachmentId, data })
}
