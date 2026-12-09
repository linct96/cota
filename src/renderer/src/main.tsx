import { createRoot } from 'react-dom/client'
import { toast } from 'sonner'
import { RouterProvider } from '@tanstack/react-router'
import { createAppRouter } from './app/router'
import { ConfirmationDialog } from './app/ConfirmationDialog'
import { ExitOverlay } from './app/ExitOverlay'
import { WorktreeRemovalDialog } from './features/workspace/dialogs/WorktreeRemovalDialog'
import { Toaster } from './components/ui/sonner'
import './styles.css'
import { useWorkspace } from './state/workspace'
import { savedLayout } from './state/workspace/subscriptions'
import { unwrap } from '../../shared/contracts'
import { applyDocumentTheme } from './lib/theme'
import { playNotificationSound } from './lib/notification-sound'

const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
const updateTheme = () => {
  const state = useWorkspace.getState()
  applyDocumentTheme(
    state.ready ? state.preferences.theme : window.desktop.initialAppearance.theme,
    state.ready
      ? state.preferences.interfaceColors
      : window.desktop.initialAppearance.interfaceColors,
    state.ready ? state.preferences.darkTheme : window.desktop.initialAppearance.darkTheme,
    state.ready ? state.preferences.lightTheme : window.desktop.initialAppearance.lightTheme,
  )
}
updateTheme()
systemTheme.addEventListener('change', updateTheme)
const stopTheme = useWorkspace.subscribe((state, previous) => {
  if (
    state.ready !== previous.ready ||
    state.preferences.theme !== previous.preferences.theme ||
    state.preferences.lightTheme !== previous.preferences.lightTheme ||
    state.preferences.darkTheme !== previous.preferences.darkTheme ||
    state.preferences.interfaceColors !== previous.preferences.interfaceColors
  )
    updateTheme()
})
const stopNotificationSound = window.desktop.onNotificationSound(playNotificationSound)
const stopWarnings = window.desktop.onWarning((message) => {
  const setupMarker = '初始化失败，工作树已保留：'
  const markerIndex = message.indexOf(setupMarker)
  if (markerIndex !== -1) {
    const title = message.slice(0, markerIndex + setupMarker.length - 1)
    const description = message.slice(markerIndex + setupMarker.length).trim()
    toast.warning(title, {
      id: `app-warning:${message}`,
      description: description || undefined,
      duration: 12000,
      action: {
        label: '复制',
        onClick: () => {
          void window.desktop.writeClipboard(message).catch(console.error)
        },
      },
    })
    return
  }
  toast.warning(message, { id: `app-warning:${message}` })
})
const stopExitLayout = window.desktop.onExitLayoutRequest(() => {
  useWorkspace.setState({ layoutFrozen: true })
  const state = useWorkspace.getState()
  return state.layoutLoaded ? savedLayout(state) : undefined
})
const stopExitProgress = window.desktop.onExitProgress((progress) => {
  if (!progress) useWorkspace.setState({ layoutFrozen: false })
})
import.meta.hot?.dispose(() => {
  stopExitLayout()
  stopExitProgress()
  stopWarnings()
  stopNotificationSound()
  stopTheme()
  systemTheme.removeEventListener('change', updateTheme)
})

if (import.meta.env.DEV) {
  document.documentElement.classList.add('dev-text-selection')
  const copyText = (event: KeyboardEvent) => {
    if (
      !(window.desktop.platform === 'darwin' ? event.metaKey : event.ctrlKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== 'c' ||
      !(event.target instanceof Element) ||
      event.target.closest('.xterm, input, textarea, [contenteditable]')
    )
      return
    const text = window.getSelection()?.toString()
    if (!text) return
    event.preventDefault()
    void window.desktop.writeClipboard(text).then(unwrap).catch(console.error)
  }
  document.addEventListener('keydown', copyText)
  import.meta.hot?.dispose(() => {
    document.removeEventListener('keydown', copyText)
    document.documentElement.classList.remove('dev-text-selection')
  })
  void import('react-grab')
}

// Terminal views own external PTY resources; do not double-mount them in development.
const router = createAppRouter()
createRoot(document.getElementById('root')!).render(
  <>
    {/* Confirmation stays available when a route error replaces the application. */}
    <ConfirmationDialog />
    <WorktreeRemovalDialog />
    <ExitOverlay />
    <Toaster
      closeButton
      containerAriaLabel="操作结果提示"
      toastOptions={{ duration: 6000, closeButtonAriaLabel: '关闭提示' }}
    />
    <RouterProvider router={router} />
  </>,
)
