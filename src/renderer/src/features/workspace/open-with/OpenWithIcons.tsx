import { useEffect, useSyncExternalStore } from 'react'
import { AppWindow, FolderOpen } from 'lucide-react'
import { isSystemFileManagerOpener, workspaceOpenerIconKey } from '../../../../../shared/open-with'
import type { WorkspaceOpenerIconInput } from '../../../../../shared/open-with'
import { cn } from '@/lib/utils'
import { getOpenerIcon, preloadOpenerIcons, subscribeOpenerIcons } from './opener-icons'

export function OpenerIcon({
  command,
  id,
  arguments: args,
  className,
}: WorkspaceOpenerIconInput & { className?: string }) {
  const key = workspaceOpenerIconKey({ id, command, arguments: args })
  const iconSrc = useSyncExternalStore(
    subscribeOpenerIcons,
    () => getOpenerIcon(key),
    () => undefined,
  )
  useEffect(() => {
    preloadOpenerIcons([{ id, command, arguments: args }])
  }, [id, command, args])
  if (iconSrc) {
    return (
      <img
        src={iconSrc}
        alt=""
        aria-hidden="true"
        draggable={false}
        data-icon="inline-start"
        className={cn(
          'open-with-app-icon open-with-native-icon size-4 shrink-0 object-contain',
          className,
        )}
      />
    )
  }

  const iconClass = cn('open-with-app-icon shrink-0', className)
  return isSystemFileManagerOpener({ id, command }) ? (
    <FolderOpen className={iconClass} data-icon="inline-start" aria-hidden="true" />
  ) : (
    <AppWindow className={iconClass} data-icon="inline-start" aria-hidden="true" />
  )
}
