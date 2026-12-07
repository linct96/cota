import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ComponentProps, MouseEvent, ReactNode, Ref } from 'react'
import { useDragDropManager } from '@dnd-kit/react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'

interface WorkspaceTabProps extends ComponentProps<'div'> {
  label: string
  icon: ReactNode
  active: boolean
  width?: CSSProperties['width']
  closeDisabled?: boolean
  closeLabel?: string
  triggerRef?: Ref<HTMLDivElement>
  onSelect: () => void
  onClose: () => void | Promise<void>
}

export function WorkspaceTab({
  label,
  icon,
  active,
  width,
  closeDisabled = false,
  closeLabel = `关闭 ${label}`,
  onSelect,
  onClose,
  ref,
  triggerRef,
  className,
  style,
  ...props
}: WorkspaceTabProps) {
  const dragManager = useDragDropManager()
  const titleRef = useRef<HTMLSpanElement>(null)
  const iconRef = useRef<HTMLSpanElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const [needsOverlay, setNeedsOverlay] = useState(false)
  const [measuredWidth, setMeasuredWidth] = useState(160)
  const tabWidth = typeof width === 'number' ? width : measuredWidth
  const overlayClose = width === undefined && needsOverlay

  useLayoutEffect(() => {
    const title = titleRef.current
    const iconElement = iconRef.current
    const close = closeRef.current
    const tab = title?.closest<HTMLElement>('.workspace-tab')
    if (typeof width === 'number' || !title || !iconElement || !close || !tab) return

    let frame = 0
    const measure = () => {
      const actualWidth = tab.clientWidth
      if (!actualWidth) return
      setMeasuredWidth(actualWidth)
      if (width !== undefined) return
      const styles = getComputedStyle(tab)
      // Use the full inline layout, regardless of the current close-button position.
      const inlineWidth =
        title.scrollWidth +
        iconElement.offsetWidth +
        close.offsetWidth +
        Number.parseFloat(styles.paddingLeft) +
        Number.parseFloat(styles.paddingRight) +
        Number.parseFloat(styles.columnGap) * 2
      setNeedsOverlay(inlineWidth > Number.parseFloat(styles.maxWidth))
    }
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(tab)
    if (width === undefined)
      for (const element of [title, iconElement, close]) observer.observe(element)
    document.fonts.addEventListener('loadingdone', schedule)
    measure()
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', schedule)
      cancelAnimationFrame(frame)
    }
  }, [label, width])

  async function closeFromKeyboard(tab: HTMLDivElement) {
    const list = tab.closest<HTMLElement>('.terminal-tab-list')
    if (!list) return
    // Keep focus in the tab strip while terminal confirmation and teardown run.
    list.focus({ preventScroll: true })
    try {
      await onClose()
    } finally {
      requestAnimationFrame(() => {
        if (
          document.activeElement !== list &&
          (list.isConnected || document.activeElement !== document.body)
        )
          return
        const next =
          document.getElementById(tab.id) ||
          list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ||
          document.getElementById('right-panel-toggle')
        next?.focus()
      })
    }
  }

  function closeWithMiddleClick(event: MouseEvent) {
    if (event.button !== 1 || closeDisabled) return
    event.preventDefault()
    void onClose()
  }

  return (
    <div
      ref={ref}
      data-width-range={tabWidth <= 80 ? 'short' : tabWidth <= 128 ? 'medium' : 'wide'}
      className={cn(
        'workspace-tab group/workspace-tab relative inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs/relaxed font-medium transition-colors select-none motion-reduce:transition-none',
        'has-[.workspace-tab-trigger:focus-visible]:ring-2 has-[.workspace-tab-trigger:focus-visible]:ring-ring/30',
        width === undefined ? 'w-auto max-w-40' : 'max-w-none',
        active && 'shadow-xs',
        className,
      )}
      style={{ width, ...style }}
    >
      <div
        {...props}
        ref={triggerRef}
        role="tab"
        aria-selected={active}
        aria-keyshortcuts={closeDisabled ? undefined : 'Delete'}
        tabIndex={active ? 0 : -1}
        className="workspace-tab-trigger inline-flex h-full min-w-0 flex-1 items-center gap-1.5 outline-none before:absolute before:inset-0"
        onClick={(event) => {
          if (!event.defaultPrevented) onSelect()
        }}
        onAuxClick={closeWithMiddleClick}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.target !== event.currentTarget) return
          if (
            event.key === 'Delete' &&
            !closeDisabled &&
            !event.repeat &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            (!dragManager || dragManager.dragOperation.status.idle)
          ) {
            event.preventDefault()
            void closeFromKeyboard(event.currentTarget)
          } else if (event.key === 'Enter' || (event.key === ' ' && !event.shiftKey)) {
            event.preventDefault()
            onSelect()
          }
        }}
      >
        <span ref={iconRef} className="workspace-tab-icon inline-flex shrink-0">
          {icon}
        </span>
        <span ref={titleRef} className="workspace-tab-title min-w-0 flex-1 truncate">
          {label}
        </span>
      </div>
      <span
        className={cn(
          'workspace-tab-actions pointer-events-none flex items-center justify-end opacity-0 transition-opacity group-has-focus-visible/workspace-tab:opacity-100 group-hover/workspace-tab:opacity-100 motion-reduce:transition-none',
          overlayClose
            ? 'workspace-tab-actions-overlay absolute inset-y-0 right-0 w-12 max-w-[calc(100%-1.5rem)] rounded-r-md pr-2.5'
            : 'relative size-4 shrink-0',
        )}
      >
        <button
          ref={closeRef}
          type="button"
          tabIndex={-1}
          aria-label={closeLabel}
          disabled={closeDisabled}
          onClick={() => void onClose()}
          onAuxClick={closeWithMiddleClick}
          className="workspace-tab-close-button pointer-events-none relative inline-flex size-4 shrink-0 items-center justify-center rounded-xs text-muted-foreground/80 transition-colors outline-none group-has-focus-visible/workspace-tab:pointer-events-auto group-hover/workspace-tab:pointer-events-auto hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/30 active:scale-90 disabled:pointer-events-none [&:disabled>svg]:opacity-30"
        >
          <X className="workspace-tab-close-icon size-3" />
        </button>
      </span>
    </div>
  )
}
