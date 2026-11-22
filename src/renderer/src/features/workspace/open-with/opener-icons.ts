import { workspaceOpenerIconKey } from '../../../../../shared/open-with'
import type { WorkspaceOpenerIconInput } from '../../../../../shared/open-with'

const iconCache = new Map<string, string>()
const inFlightKeys = new Set<string>()
const pendingBatch = new Map<string, string>()
const listeners = new Set<() => void>()
let batchScheduled = false

export function subscribeOpenerIcons(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getOpenerIcon(key: string): string | undefined {
  return iconCache.get(key)
}

async function flushPendingIcons(): Promise<void> {
  batchScheduled = false
  const entries = [...pendingBatch.entries()]
  pendingBatch.clear()
  const ids = [...new Set(entries.map(([, id]) => id))]

  try {
    const result = await window.desktop.getWorkspaceOpenerIcons(ids)
    if (!result.ok) return
    let changed = false
    for (const [key, dataUrl] of Object.entries(result.value)) {
      if (dataUrl && iconCache.get(key) !== dataUrl) {
        iconCache.set(key, dataUrl)
        changed = true
      }
    }
    if (changed) for (const listener of listeners) listener()
  } catch {
    // Keep fallback icons if the IPC call fails.
  } finally {
    for (const [key] of entries) inFlightKeys.delete(key)
  }
}

export function preloadOpenerIcons(openers: WorkspaceOpenerIconInput[]): void {
  for (const opener of openers) {
    const key = workspaceOpenerIconKey(opener)
    if (iconCache.has(key) || inFlightKeys.has(key)) continue
    inFlightKeys.add(key)
    pendingBatch.set(key, opener.id)
  }
  if (pendingBatch.size && !batchScheduled) {
    batchScheduled = true
    queueMicrotask(() => void flushPendingIcons())
  }
}
