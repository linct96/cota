import { useMemo } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CloudDownload,
  LoaderCircle,
  RefreshCw,
  Upload,
} from 'lucide-react'
import { useSourceControl } from '@/state/source-control-store'
import { useLoadingIndicator } from '@/hooks/use-loading-indicator'
import { resolveNetworkActions } from '@/features/source-control/lib/network-actions'
import type { RemoteAction } from '@/features/source-control/lib/network-actions'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { SourceControlBranchPicker } from './SourceControlBranchPicker'
import type { SourceControlChangesPanelProps } from './source-control-changes-types'

function RemoteActionIcon({
  action,
  loading = false,
  inlineStart = false,
}: {
  action: RemoteAction
  loading?: boolean
  inlineStart?: boolean
}) {
  const iconProps = inlineStart ? { 'data-icon': 'inline-start' as const, 'aria-hidden': true } : {}
  if (loading) {
    if (action === 'sync')
      return (
        <RefreshCw className="source-control-sync-icon motion-safe:animate-spin" {...iconProps} />
      )
    return (
      <LoaderCircle
        className="source-control-network-loading-icon motion-safe:animate-spin"
        {...iconProps}
      />
    )
  }
  switch (action) {
    case 'sync':
      return <RefreshCw className="source-control-sync-icon" {...iconProps} />
    case 'pull':
      return <ArrowDown className="source-control-pull-icon" {...iconProps} />
    case 'push':
      return <ArrowUp className="source-control-push-icon" {...iconProps} />
    case 'publish':
      return <Upload className="source-control-publish-icon" {...iconProps} />
    case 'fetch':
      return <CloudDownload className="source-control-fetch-icon" {...iconProps} />
  }
}

const actionClassName: Record<RemoteAction, string> = {
  sync: 'source-control-sync',
  pull: 'source-control-pull',
  push: 'source-control-push',
  publish: 'source-control-publish',
  fetch: 'source-control-fetch',
}

export function SourceControlNetworkActions({
  workspace,
  pending,
  activeRemoteAction,
  references,
  mutate,
  selectedRemote,
}: Pick<
  SourceControlChangesPanelProps,
  'workspace' | 'pending' | 'activeRemoteAction' | 'references' | 'mutate'
> & { selectedRemote: string }) {
  const status = useSourceControl((state) => state.sessions[workspace.id]?.status)
  const disabled = pending || !status
  const target = useMemo(
    () => ({ projectPath: workspace.projectPath, workspaceId: workspace.id }),
    [workspace.projectPath, workspace.id],
  )
  const resolved = useMemo(
    () =>
      status ? resolveNetworkActions({ status, references, selectedRemote, pending }) : undefined,
    [status, references, selectedRemote, pending],
  )
  const primary = resolved?.primary
  const primaryBusy = !!primary && activeRemoteAction === primary.action
  const primaryLoading = useLoadingIndicator(primaryBusy)

  async function remoteAction(action: RemoteAction) {
    if (action === 'fetch') return mutate({ ...target, action, remote: selectedRemote })
    if (!status?.branch || !status.head) return
    const identity = { branch: status.branch, head: status.head }
    if (action === 'publish')
      return mutate({ ...target, ...identity, action, remote: selectedRemote })
    if (status.tracking)
      return mutate({ ...target, ...identity, action, tracking: status.tracking })
  }

  return (
    <div className="source-control-context min-w-0 flex-none px-2 py-1.5">
      <div className="source-control-branch-row flex min-w-0 items-center justify-between gap-1">
        {status && resolved && primary && (
          <>
            <SourceControlBranchPicker
              mode="switch"
              status={status}
              references={references}
              pending={pending}
              onSelect={(ref) => {
                void mutate({
                  ...target,
                  action: 'switch-branch',
                  ref,
                  branch: status.branch,
                  head: status.head,
                })
              }}
              onDelete={(ref) =>
                mutate({
                  ...target,
                  action: 'delete-branch',
                  ref,
                  branch: status.branch,
                  head: status.head,
                })
              }
              onCreate={(name, switchBranch) =>
                status.head
                  ? mutate({
                      ...target,
                      action: switchBranch ? 'create-and-switch-branch' : 'create-branch',
                      name,
                      branch: status.branch,
                      head: status.head,
                    })
                  : Promise.resolve(false)
              }
            />
            <ButtonGroup className="source-control-network-buttons shrink-0" aria-label="远端操作">
              <Button
                variant="outline"
                size="sm"
                className={cn('source-control-network-primary', actionClassName[primary.action])}
                disabled={primary.disabled || primaryLoading}
                title={primary.title}
                aria-busy={primaryBusy || primaryLoading}
                aria-label={primaryBusy || primaryLoading ? primary.loadingLabel : undefined}
                onClick={() => void remoteAction(primary.action)}
              >
                <RemoteActionIcon action={primary.action} loading={primaryLoading} inlineStart />
                {primary.label}
                {primary.action === 'sync' &&
                  ((primary.ahead ?? 0) > 0 || (primary.behind ?? 0) > 0) && (
                    <span className="source-control-sync-counts flex shrink-0 items-center gap-0.5 tabular-nums">
                      {(primary.ahead ?? 0) > 0 && (
                        <>
                          <ArrowUp className="source-control-ahead-icon" aria-hidden="true" />
                          {primary.ahead}
                        </>
                      )}
                      {(primary.behind ?? 0) > 0 && (
                        <>
                          <ArrowDown className="source-control-behind-icon" aria-hidden="true" />
                          {primary.behind}
                        </>
                      )}
                    </span>
                  )}
                {primary.action === 'push' && (primary.ahead ?? 0) > 0 && (
                  <span className="source-control-push-count shrink-0 tabular-nums">
                    {primary.ahead}
                  </span>
                )}
                {primary.action === 'pull' && (primary.behind ?? 0) > 0 && (
                  <span className="source-control-pull-count shrink-0 tabular-nums">
                    {primary.behind}
                  </span>
                )}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="source-control-network-menu-trigger"
                  render={<Button variant="outline" size="icon-sm" />}
                  aria-label="更多远端操作"
                  disabled={disabled}
                >
                  <ChevronDown className="source-control-network-menu-icon" />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="source-control-network-menu" align="end">
                  <DropdownMenuGroup className="source-control-network-menu-actions">
                    {resolved.menu.map((item) => (
                      <DropdownMenuItem
                        key={item.action}
                        className={actionClassName[item.action]}
                        disabled={item.disabled}
                        title={item.title}
                        onClick={() => void remoteAction(item.action)}
                      >
                        <RemoteActionIcon action={item.action} />
                        {item.menuLabel}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </ButtonGroup>
          </>
        )}
      </div>
    </div>
  )
}
