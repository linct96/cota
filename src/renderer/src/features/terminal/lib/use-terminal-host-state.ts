import { useEffect, useState } from 'react'
import { unwrap } from '../../../../../shared/contracts'
import type { TerminalHostEvent } from '../../../../../shared/contracts'

export type TerminalHostConnectionState = Exclude<TerminalHostEvent, 'resumed'>

const RECONNECTING_DISPLAY_DELAY_MS = 350

export function useTerminalHostState(): {
  hostState: TerminalHostConnectionState
  showReconnecting: boolean
} {
  const [hostState, setHostState] = useState<TerminalHostConnectionState>('connected')
  const [reconnectingVisible, setReconnectingVisible] = useState(false)

  useEffect(() => {
    let disposed = false
    let seenEvent = false
    const applyState = (next: TerminalHostConnectionState) => {
      setHostState(next)
      setReconnectingVisible(false)
    }
    const stop = window.desktop.onTerminalHost((event) => {
      if (disposed || event === 'resumed') return
      seenEvent = true
      applyState(event)
    })
    void window.desktop
      .terminalHostState()
      .then(unwrap)
      .then((state) => {
        if (!disposed && !seenEvent) applyState(state)
      })
      .catch(() => {})
    return () => {
      disposed = true
      stop()
    }
  }, [])

  useEffect(() => {
    if (hostState !== 'reconnecting') return
    const timer = window.setTimeout(
      () => setReconnectingVisible(true),
      RECONNECTING_DISPLAY_DELAY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [hostState])

  return {
    hostState,
    showReconnecting: hostState === 'reconnecting' && reconnectingVisible,
  }
}
