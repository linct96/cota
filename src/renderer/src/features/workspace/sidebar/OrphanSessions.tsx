import { useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { abbreviateHomePath } from '@/lib/utils'
import { useWorkspace } from '@/state/workspace'
import { unwrap } from '../../../../../shared/contracts'

export function OrphanSessions() {
  const sessions = useWorkspace((state) => state.orphanSessions)
  const removingWorkspace = useWorkspace((state) => state.removingWorkspace)
  const [closing, setClosing] = useState<string>()
  const [error, setError] = useState<string>()
  if (!sessions.length) return null

  async function close(id: string) {
    setClosing(id)
    setError(undefined)
    try {
      if (unwrap(await window.desktop.closeTerminal(id)))
        useWorkspace.setState((state) => ({
          orphanSessions: state.orphanSessions.filter((session) => session.id !== id),
        }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setClosing(undefined)
    }
  }

  return (
    <Collapsible className="orphan-sessions px-2 pb-2 border-t" render={<section />}>
      <CollapsibleTrigger
        render={<Button variant="project" />}
        className="orphan-sessions-trigger w-full justify-start"
      >
        未关联终端（{sessions.length}）
      </CollapsibleTrigger>
      <CollapsibleContent className="orphan-sessions-list flex flex-col gap-1">
        {sessions.map((session) => (
          <div className="orphan-session-row flex items-center gap-2" key={session.id}>
            <span
              className="orphan-session-path min-w-0 flex-1 truncate text-xs [unicode-bidi:plaintext]"
              title={abbreviateHomePath(session.cwd)}
            >
              {abbreviateHomePath(session.cwd)}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="orphan-session-close"
              aria-label={`${session.exited ? '关闭' : '结束'}终端：${abbreviateHomePath(session.cwd)}`}
              disabled={!!closing || !!removingWorkspace}
              onClick={() => void close(session.id)}
            >
              {session.exited ? '关闭' : '结束'}
            </Button>
          </div>
        ))}
        {error && (
          <Alert variant="destructive" className="orphan-session-error mt-1">
            <CircleAlert className="orphan-session-error-icon" aria-hidden="true" />
            <AlertDescription className="orphan-session-error-message wrap-anywhere">
              {error}
            </AlertDescription>
          </Alert>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
