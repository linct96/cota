import { useEffect, useState } from 'react'
import { createLoadingIndicator } from '@/lib/loading-indicator'
import type { LoadingIndicatorOptions } from '@/lib/loading-indicator'

// TSX enables Fast Refresh to track changes to this hook's internal Hook order.
export function useLoadingIndicator(pending: boolean, options?: LoadingIndicatorOptions) {
  const [visible, setVisible] = useState(false)
  const [indicator] = useState(() => createLoadingIndicator(setVisible, options))
  useEffect(() => {
    indicator.update(pending)
  }, [indicator, pending])
  useEffect(() => indicator.cancel, [indicator])
  return visible
}
