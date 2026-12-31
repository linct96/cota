import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { StableCellFitAddon } from '@/features/terminal/lib/terminal-stable-cell-fit-addon'
import { enableTerminalUnicode } from '../../../../../shared/terminal-unicode'
import { MAX_TERMINALS, unwrap } from '../../../../../shared/contracts'
import type { TerminalEvent, TerminalHostEvent } from '../../../../../shared/contracts'
import { useWorkspace } from '@/state/workspace'
import type { TerminalTab } from '@/state/workspace'
import {
  TerminalExitedFooter,
  TerminalPaneErrorOverlay,
  TerminalStartupError,
} from './TerminalStatusOverlays'
import { createTerminalRenderer } from '@/features/terminal/lib/terminal-renderer'
import { installTerminalInput } from '@/features/terminal/lib/terminal-input'
import { installTerminalScroll } from '@/features/terminal/lib/terminal-scroll'
import { installTerminalWheel } from '@/features/terminal/lib/terminal-wheel'
import { compactPath } from '@/lib/utils'
import {
  installTerminalAppearance,
  terminalAppearanceOptions,
} from '@/features/terminal/lib/terminal-appearance'
import { observeDocumentTheme } from '@/lib/theme'

function openTerminalLink(event: MouseEvent, url: string) {
  const modifier = window.desktop.platform === 'darwin' ? event.metaKey : event.ctrlKey
  if (modifier && event.button === 0)
    void window.desktop.openTerminalLink(url).then(unwrap).catch(console.error)
}

function writeForAttach(terminal: Terminal, data: string, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const finish = (error?: unknown) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(signal.reason)
    const timer = setTimeout(() => finish(new Error('终端视图渲染超时；可重连后台会话。')), 15_000)
    signal.addEventListener('abort', abort, { once: true })
    try {
      terminal.write(data, () => finish())
    } catch (error) {
      finish(error)
    }
  })
}

export function TerminalView({
  tab,
  active,
  focused = active,
}: {
  tab: TerminalTab
  active: boolean
  focused?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const readingOffset = useRef<number | undefined>(undefined)
  const [recovery, setRecovery] = useState<'reconnecting' | 'disconnected' | 'attach-failed'>()
  const [hasConnected, setHasConnected] = useState(false)
  const [createFailed, setCreateFailed] = useState(false)
  const [viewRevision, setViewRevision] = useState(0)
  const [dismissedError, setDismissedError] = useState<string>()
  const retryAttach = useRef<() => void>(undefined)
  const retryCreate = useRef<() => void>(undefined)
  const instance = useRef<{
    terminal: Terminal
    fit: { fit: () => boolean }
    renderer: ReturnType<typeof createTerminalRenderer>
  } | null>(null)
  const gpuAcceleration = useWorkspace((state) => state.preferences.terminalGpuAcceleration)
  const scrollback = useWorkspace((state) => state.preferences.scrollback)
  const focusVersion = useWorkspace((state) => state.focusVersion)
  const removingWorkspace = useWorkspace((state) => state.removingWorkspace)
  const canOpenAnotherTerminal = useWorkspace(
    (state) => !state.removingWorkspace && state.tabs.length < MAX_TERMINALS,
  )
  const id = tab.id
  const projectPath = tab.projectPath
  const workspaceId = tab.workspaceId
  const kind = tab.kind
  const provider = tab.provider
  const launchId = tab.launchId
  const status = tab.closingStatus ?? tab.status
  const focusPane = () => {
    const state = useWorkspace.getState()
    if (active && !state.removingWorkspace && state.activeTabs[workspaceId] !== id)
      state.selectTab(id)
  }

  useEffect(() => {
    const container = host.current
    const terminal = new Terminal({
      cursorInactiveStyle: 'none',
      linkHandler: { activate: openTerminalLink },
      scrollback: useWorkspace.getState().preferences.scrollback,
      scrollbar: { width: 6 },
      scrollSensitivity: 1.15,
      fastScrollSensitivity: 5,
      macOptionIsMeta: false,
      macOptionClickForcesSelection: true,
      allowProposedApi: true,
      vtExtensions: { kittyKeyboard: true },
      ...terminalAppearanceOptions(useWorkspace.getState().preferences.terminalAppearance),
    })
    enableTerminalUnicode(terminal)
    const fit = new StableCellFitAddon()
    terminal.loadAddon(fit)
    terminal.loadAddon(new WebLinksAddon(openTerminalLink))
    terminal.open(host.current!)
    const scrolling = installTerminalScroll(terminal)
    const wheel = installTerminalWheel(terminal)
    let disposed = false
    let replaying = false
    let closing = false
    let pendingFit: Animation | undefined
    const viewportFit = {
      fit: () => {
        if (disposed || replaying || closing || !container?.clientWidth || !container.clientHeight)
          return false
        const expansion = container.closest('[data-pane-expanding]')?.getAnimations()[0]
        if (expansion) {
          // Keep the terminal grid stable until the surviving pane reaches its final size.
          if (pendingFit !== expansion) {
            pendingFit = expansion
            const refit = () => {
              if (pendingFit !== expansion) return
              pendingFit = undefined
              viewportFit.fit()
            }
            void expansion.finished.then(refit, refit)
          }
          return false
        }
        scrolling.preserve(() => fit.fit())
        return true
      },
    }
    const renderer = createTerminalRenderer(terminal, viewportFit)
    const appearance = installTerminalAppearance(terminal, container!, () => {
      const settings = useWorkspace.getState().preferences
      renderer.update('off', false)
      renderer.update(settings.terminalGpuAcceleration, !!container?.clientWidth)
      fitAndResize()
    })
    const updateAppearance = () => {
      appearance.update(useWorkspace.getState().preferences.terminalAppearance)
      fitAndResize()
    }
    const stopAppearance = useWorkspace.subscribe((state, previous) => {
      if (state.preferences.terminalAppearance !== previous.preferences.terminalAppearance)
        updateAppearance()
    })
    const stopTheme = observeDocumentTheme(updateAppearance)
    instance.current = { terminal, fit: viewportFit, renderer }
    let connected = false
    let restoreFocus = false
    let attachmentId: string | undefined
    let lostHost = false
    let attachController: AbortController | undefined
    let restoredOnce = false
    let hostEventSeen = false
    let wakeFrame: number | undefined
    const pending: TerminalEvent[] = []
    terminal.options.disableStdin = true
    const live = () =>
      connected &&
      !disposed &&
      !closing &&
      useWorkspace.getState().tabs.find((item) => item.id === id)?.status === 'running'
    const fitAndResize = () => viewportFit.fit()
    const resize = terminal.onResize(({ cols, rows }) => {
      if (live())
        void window.desktop.resizeTerminal(id, cols, rows).then(unwrap).catch(console.error)
    })
    const textarea = terminal.textarea!
    const onInputFocus = () => window.desktop.setTerminalInputFocused(true)
    const onInputBlur = () => window.desktop.setTerminalInputFocused(false)
    textarea.addEventListener('focus', onInputFocus)
    textarea.addEventListener('blur', onInputBlur)
    const input = installTerminalInput(terminal, {
      platform: window.desktop.platform,
      canSend: live,
      getShortcuts: () => useWorkspace.getState().preferences.shortcuts,
      onShortcut: (action) => {
        if (action === 'copy') {
          if (terminal.hasSelection())
            void window.desktop
              .writeClipboard(terminal.getSelection())
              .then(unwrap)
              .catch(console.error)
        } else if (action === 'paste') {
          void window.desktop
            .readClipboard()
            .then(unwrap)
            .then((text) => {
              if (live()) terminal.paste(text)
            })
            .catch(console.error)
        } else if (action === 'select-all') terminal.selectAll()
        else if (action === 'clear') terminal.clear()
        else if (action === 'new-line' && live())
          void window.desktop.writeTerminal(id, '\x1b\r').then(unwrap).catch(console.error)
        else if (action === 'scroll-up') terminal.scrollPages(-1)
        else if (action === 'scroll-down') terminal.scrollPages(1)
        else if (action === 'scroll-top') terminal.scrollToTop()
        else if (action === 'scroll-bottom') terminal.scrollToBottom()
      },
      write: (value, encoding) => {
        void window.desktop.writeTerminal(id, value, encoding).then(unwrap).catch(console.error)
      },
    })
    const resetAttachment = () => {
      attachController?.abort()
      attachController = undefined
      replaying = false
      connected = false
      attachmentId = undefined
      pending.length = 0
      terminal.options.disableStdin = true
    }
    const failAttachment = (error: unknown, attachment: string, attaching = true) => {
      resetAttachment()
      setRecovery(attaching ? 'attach-failed' : undefined)
      setCreateFailed(!attaching)
      void window.desktop.detachTerminal(id, attachment).catch(() => {})
      const message = error instanceof Error ? error.message : String(error)
      const state = useWorkspace.getState()
      if (attaching) state.reportTerminalViewError(id, message)
      else state.updateTab(id, { status: 'error', error: message })
    }
    const apply = (event: TerminalEvent) => {
      if (event.type === 'closing') {
        closing = event.closing
        const element = host.current
        if (closing) restoreFocus = !!element?.contains(document.activeElement)
        if (element) element.inert = closing
        terminal.options.disableStdin =
          !connected ||
          closing ||
          useWorkspace.getState().tabs.find((item) => item.id === id)?.status !== 'running'
        if (closing) terminal.blur()
        else {
          if (connected) {
            for (const queued of pending.splice(0)) {
              if (queued.attachmentId !== attachmentId) break
              apply(queued)
            }
            fitAndResize()
          }
          if (restoreFocus && element?.clientWidth && document.activeElement === document.body)
            terminal.focus()
        }
        return
      }
      // Keep shutdown output queued until failure; successful close disposes the view.
      if (closing) {
        pending.push(event)
        return
      }
      if (event.type === 'data') {
        const source = event.attachmentId
        try {
          terminal.write(event.data, () => {
            if (!disposed && source === attachmentId)
              window.desktop.acknowledge(id, source, event.data.length)
          })
        } catch (error) {
          failAttachment(error, source)
        }
      } else if (event.type === 'activity') {
        useWorkspace.getState().updateTab(id, { shellActivity: event.activity })
      } else {
        terminal.options.disableStdin = true
        useWorkspace.getState().updateTab(
          id,
          event.type === 'exit'
            ? {
                status: 'exited',
                exitCode: event.exitCode,
              }
            : { status: 'error', error: event.error },
        )
      }
    }
    const unsubscribe = window.desktop.onTerminal(id, (event) => {
      if (disposed) return
      if (event.type === 'closing') {
        apply(event)
        return
      }
      if (!attachmentId || event.attachmentId !== attachmentId) return
      // An invalidated stream must not wait behind a stuck snapshot or a closing overlay.
      if (event.type === 'error' && event.viewDetached) failAttachment(event.error, attachmentId)
      else if (connected) apply(event)
      else pending.push(event)
    })
    // Native window zoom emits a stream of intermediate sizes. A PTY resize can
    // cause a TUI to erase its scrollback and redraw, so fit only the settled grid.
    let fitTimer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(fitTimer)
      if (!disposed && !replaying) fitTimer = setTimeout(fitAndResize, 80)
    })
    const showMouse = () => container?.classList.remove('terminal-mouse-hidden')
    const hideMouse = (event: KeyboardEvent) => {
      if (
        useWorkspace.getState().preferences.terminalAppearance.mouseHideWhileTyping &&
        !event.metaKey &&
        !event.ctrlKey &&
        !['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)
      )
        container?.classList.add('terminal-mouse-hidden')
    }
    // xterm stops keydown from bubbling for normal terminal input.
    container?.addEventListener('keydown', hideMouse, true)
    container?.addEventListener('pointermove', showMouse)
    container?.addEventListener('pointerleave', showMouse)
    container?.addEventListener('blur', showMouse, true)
    observer.observe(host.current!)
    updateAppearance()
    const syncSize = () => {
      const { cols, rows } = terminal
      if (fitAndResize() && live() && cols === terminal.cols && rows === terminal.rows)
        void window.desktop.resizeTerminal(id, cols, rows).then(unwrap).catch(console.error)
    }
    const attach = (allowCreate: boolean) => {
      const controller = new AbortController()
      attachController = controller
      const attachment = crypto.randomUUID()
      attachmentId = attachment
      const current = () => !disposed && !controller.signal.aborted
      let attaching = false
      void (async () => {
        if (
          allowCreate &&
          useWorkspace.getState().tabs.find((item) => item.id === id)?.status === 'starting'
        ) {
          unwrap(
            await window.desktop.createTerminal({
              id,
              projectPath,
              workspaceId,
              startupCommand: useWorkspace.getState().tabs.find((item) => item.id === id)
                ?.startupCommand,
              ...(kind === 'agent'
                ? { kind, provider: provider!, launchId: launchId! }
                : { kind: 'shell' as const }),
              cols: terminal.cols,
              rows: terminal.rows,
            }),
          )
          if (!current()) return
          const state = useWorkspace.getState()
          if (state.tabs.find((item) => item.id === id)?.status === 'starting')
            state.updateTab(id, { status: 'running' })
        }
        if (!current()) return
        attaching = true
        const attached = unwrap(
          await window.desktop.attachTerminal({
            id,
            projectPath,
            workspaceId,
            attachmentId: attachment,
          }),
        )
        if (!current()) {
          void window.desktop.detachTerminal(id, attachment).catch(() => {})
          return
        }
        const state = useWorkspace.getState()
        if (state.tabs.find((item) => item.id === id)?.status === 'starting')
          state.updateTab(
            id,
            attached.exited
              ? { status: 'exited', exitCode: attached.exitCode }
              : { status: 'running' },
          )
        // Drain old xterm writes before replacing the buffer with an authoritative snapshot.
        await writeForAttach(terminal, '', controller.signal)
        if (!current()) return
        const offset = restoredOnce ? scrolling.offset : readingOffset.current
        // Serialized cursor movements are relative to the Host's original grid.
        replaying = true
        terminal.reset()
        const restoreScroll = scrolling.prepareRestore(offset)
        terminal.resize(attached.cols, attached.rows)
        await writeForAttach(terminal, attached.snapshot, controller.signal)
        if (!current()) return
        replaying = false
        restoreScroll()
        restoredOnce = true
        connected = true
        setHasConnected(true)
        setCreateFailed(false)
        setDismissedError(undefined)
        useWorkspace.getState().updateTab(id, {
          status: attached.exited ? 'exited' : 'running',
          startupCommand: undefined,
          shellActivity: attached.shellActivity,
          exitCode: attached.exitCode,
          agent: attached.agent,
          agentRevision: attached.agentRevision,
          cwd: attached.cwd,
          error: undefined,
          viewError: undefined,
        })
        terminal.options.disableStdin = !live()
        setRecovery(undefined)
        for (const event of pending.splice(0)) {
          if (!current()) return
          apply(event)
        }
        // The Host already has attached.cols/rows. Only an actual change needs a resize.
        fitAndResize()
      })().catch((error: unknown) => {
        if (current()) failAttachment(error, attachment, attaching)
      })
    }
    retryAttach.current = () => {
      if (lostHost || attachmentId || disposed || closing) return
      setRecovery('reconnecting')
      // A stalled xterm write queue cannot be trusted to replay another snapshot.
      setViewRevision((revision) => revision + 1)
    }
    retryCreate.current = () => {
      if (lostHost || attachmentId || disposed) return
      setCreateFailed(false)
      useWorkspace.getState().updateTab(id, { status: 'starting', error: undefined })
      attach(true)
    }
    const hostChanged = (event: TerminalHostEvent) => {
      if (disposed) return
      if (event === 'resumed') {
        if (wakeFrame !== undefined) cancelAnimationFrame(wakeFrame)
        wakeFrame = requestAnimationFrame(() => {
          wakeFrame = undefined
          if (!container?.clientWidth || !container.clientHeight) return
          terminal.refresh(0, terminal.rows - 1)
          syncSize()
        })
        return
      }
      const firstHostEvent = !hostEventSeen
      hostEventSeen = true
      if (event === 'connected') {
        if (lostHost || (firstHostEvent && !attachmentId)) {
          lostHost = false
          setRecovery('reconnecting')
          attach(false)
        }
        return
      }
      if (
        useWorkspace.getState().tabs.find((item) => item.id === id)?.status === 'exited' &&
        connected
      )
        return
      lostHost = true
      closing = false
      if (container) container.inert = false
      resetAttachment()
      setRecovery(event)
    }
    const stopHost = window.desktop.onTerminalHost(hostChanged)
    void window.desktop
      .terminalHostState()
      .then(unwrap)
      .then((state) => {
        if (disposed || hostEventSeen) return
        if (state === 'connected') attach(viewRevision === 0)
        else hostChanged(state)
      })
      .catch((error: unknown) => {
        if (!disposed && !hostEventSeen)
          useWorkspace.getState().updateTab(id, { status: 'error', error: String(error) })
      })
    return () => {
      disposed = true
      retryAttach.current = undefined
      retryCreate.current = undefined
      setHasConnected(false)
      setCreateFailed(false)
      setDismissedError(undefined)
      readingOffset.current = scrolling.offset
      if (document.activeElement === textarea) onInputBlur()
      textarea.removeEventListener('focus', onInputFocus)
      textarea.removeEventListener('blur', onInputBlur)
      input.dispose()
      wheel.dispose()
      scrolling.dispose()
      if (container) container.inert = false
      observer.disconnect()
      clearTimeout(fitTimer)
      container?.removeEventListener('keydown', hideMouse, true)
      container?.removeEventListener('pointermove', showMouse)
      container?.removeEventListener('pointerleave', showMouse)
      container?.removeEventListener('blur', showMouse, true)
      stopAppearance()
      stopTheme()
      appearance.dispose()
      stopHost()
      if (wakeFrame !== undefined) cancelAnimationFrame(wakeFrame)
      unsubscribe()
      if (attachmentId) void window.desktop.detachTerminal(id, attachmentId).catch(() => {})
      resetAttachment()
      resize.dispose()
      renderer.dispose()
      terminal.dispose()
      instance.current = null
    }
  }, [id, projectPath, workspaceId, kind, provider, launchId, viewRevision])

  useEffect(() => {
    instance.current?.renderer.update(gpuAcceleration, active)
  }, [
    gpuAcceleration,
    active,
    id,
    projectPath,
    workspaceId,
    kind,
    provider,
    launchId,
    viewRevision,
  ])

  useEffect(() => {
    if (instance.current) instance.current.terminal.options.scrollback = scrollback
  }, [scrollback])
  useEffect(() => {
    if (!focused) return
    const frame = requestAnimationFrame(() => {
      const current = instance.current
      if (!current || !host.current?.clientWidth) return
      current.fit.fit()
      // Preserve keyboard navigation and async tab closure without blocking pointer selection.
      if (!document.activeElement?.matches('[role="tab"]:focus-visible, .terminal-tab-list'))
        current.terminal.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [focused, id, focusVersion, viewRevision])

  const isHostRecovering = recovery === 'reconnecting' || recovery === 'disconnected'
  const showAttachFailed = recovery === 'attach-failed' && !tab.closingStatus
  const showStartupError = !recovery && !hasConnected && !!tab.error && !tab.closingStatus
  const showRuntimeError =
    !recovery && hasConnected && !!tab.error && dismissedError !== tab.error && !tab.closingStatus
  const isScreenDimmed = isHostRecovering || showAttachFailed || status === 'exited'

  const reopenTerminal = () => {
    const state = useWorkspace.getState()
    state.newTerminal(tab.kind === 'agent' ? tab.provider : undefined, tab.workspaceId)
  }

  return (
    <section
      aria-label={compactPath(tab.cwd || tab.projectPath)}
      onPointerDownCapture={focusPane}
      onFocusCapture={focusPane}
      hidden={!active}
      style={{ display: active ? 'flex' : 'none' }}
      className="terminal-view col-start-1 row-start-1 size-full min-h-0 min-w-0 flex-col"
    >
      <div className="terminal-screen-container relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={host}
          className="terminal-screen size-full overflow-hidden"
          data-dimmed={isScreenDimmed || undefined}
        />
        {showAttachFailed && (
          <TerminalPaneErrorOverlay
            rawError={tab.viewError}
            retryLabel="重连"
            onRetry={() => retryAttach.current?.()}
          />
        )}
        {showRuntimeError && (
          <TerminalPaneErrorOverlay
            rawError={tab.error}
            onDismiss={() => setDismissedError(tab.error)}
          />
        )}
        {showStartupError && (
          <TerminalStartupError
            error={tab.error!}
            onRetry={createFailed ? () => retryCreate.current?.() : undefined}
            onClose={
              !removingWorkspace ? () => void useWorkspace.getState().closePane(id) : undefined
            }
          />
        )}
      </div>
      {status === 'exited' && !tab.closingStatus && (
        <TerminalExitedFooter
          exitCode={tab.exitCode}
          canReopen={canOpenAnotherTerminal}
          canClose={!removingWorkspace}
          onReopen={reopenTerminal}
          onClose={() => void useWorkspace.getState().closePane(id)}
        />
      )}
    </section>
  )
}
