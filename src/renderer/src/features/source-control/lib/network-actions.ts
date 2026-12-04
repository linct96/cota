import type {
  GitReferences,
  GitRemoteMutation,
  GitStatus,
} from '../../../../../shared/source-control'

export type RemoteAction = GitRemoteMutation['action']

export interface NetworkActionDescriptor {
  action: RemoteAction
  label: string
  menuLabel: string
  loadingLabel: string
  disabled: boolean
  title?: string
  ahead?: number
  behind?: number
}

export interface ResolvedNetworkActions {
  primary: NetworkActionDescriptor
  menu: NetworkActionDescriptor[]
}

export function isRemoteMutationAction(action: string): action is RemoteAction {
  return (
    action === 'fetch' ||
    action === 'pull' ||
    action === 'push' ||
    action === 'publish' ||
    action === 'sync'
  )
}

function conflictOrMergeMessage(
  actionName: string,
  mergePending: boolean,
  hasConflicts: boolean,
): string | undefined {
  if (mergePending && hasConflicts) return `请先解决冲突并完成当前合并提交，再${actionName}。`
  if (mergePending) return `请先完成当前合并提交，再${actionName}。`
  if (hasConflicts) return `请先解决现有合并冲突，再${actionName}。`
  return undefined
}

export function resolveNetworkActions({
  status,
  references,
  selectedRemote,
  pending,
}: {
  status: GitStatus
  references?: GitReferences
  selectedRemote: string
  pending: boolean
}): ResolvedNetworkActions {
  const networkDisabled = pending || !references
  const mergePending = !!status.merge
  const hasConflicts = status.entries.some((entry) => entry.area === 'conflict')
  const blockedByMergeOrConflict = mergePending || hasConflicts
  const hasTracking = !!status.tracking
  const trackingRemoteValid =
    hasTracking && (!references || references.remotes.includes(status.tracking!.remote))
  const hasValidRemote = !!selectedRemote && !!references?.remotes.includes(selectedRemote)
  const isUnpublishedBranch = !!status.branch && !hasTracking && !status.upstream
  const trackingRef = status.tracking ? `${status.tracking.remote}/${status.tracking.branch}` : ''

  const trackingUnavailableReason = !status.branch
    ? !hasValidRemote && references
      ? '当前处于分离 HEAD，且尚未配置远端仓库。'
      : '当前处于分离 HEAD，无法执行此操作。'
    : !status.head
      ? '当前分支还没有提交。'
      : !hasTracking
        ? status.upstream
          ? '当前分支追踪本地上游，请在终端处理。'
          : '当前分支尚未发布到远端。'
        : !trackingRemoteValid
          ? `追踪的远端「${status.tracking!.remote}」未配置。`
          : undefined

  const syncDisabled =
    networkDisabled ||
    blockedByMergeOrConflict ||
    !status.branch ||
    !status.head ||
    !hasTracking ||
    !trackingRemoteValid
  const pullDisabled = syncDisabled
  const pushDisabled = syncDisabled
  const publishDisabled =
    networkDisabled ||
    blockedByMergeOrConflict ||
    !isUnpublishedBranch ||
    !status.head ||
    !hasValidRemote
  const fetchDisabled = networkDisabled || !hasValidRemote

  const syncTitle =
    conflictOrMergeMessage('同步', mergePending, hasConflicts) ||
    trackingUnavailableReason ||
    (status.ahead > 0 && status.behind > 0
      ? `与 ${trackingRef} 同步（拉取并推送）`
      : `与 ${trackingRef} 同步`)

  const pullTitle =
    conflictOrMergeMessage('拉取', mergePending, hasConflicts) ||
    trackingUnavailableReason ||
    `从 ${trackingRef} 拉取（仅快进）`

  const pushTitle =
    conflictOrMergeMessage('推送', mergePending, hasConflicts) ||
    trackingUnavailableReason ||
    `推送至 ${trackingRef}`

  const publishTitle =
    conflictOrMergeMessage('发布', mergePending, hasConflicts) ||
    (!status.branch
      ? '当前处于分离 HEAD，无法发布。'
      : !isUnpublishedBranch
        ? '当前分支已有上游。'
        : !status.head
          ? '当前分支还没有提交，暂不能发布。'
          : !hasValidRemote && references
            ? '尚未配置远端仓库，无法发布。'
            : `发布到 ${selectedRemote}/${status.branch}`)

  const fetchTitle =
    !hasValidRemote && references
      ? '尚未配置远端仓库。'
      : `从 ${selectedRemote || '远端'} 获取分支，不改工作文件`

  const syncDescriptor: NetworkActionDescriptor = {
    action: 'sync',
    label: '同步',
    menuLabel: '同步',
    loadingLabel: '正在同步',
    disabled: syncDisabled,
    title: syncTitle,
    ahead: status.upstream ? status.ahead : 0,
    behind: status.upstream ? status.behind : 0,
  }

  const pullDescriptor: NetworkActionDescriptor = {
    action: 'pull',
    label: '拉取',
    menuLabel: '拉取',
    loadingLabel: '正在拉取',
    disabled: pullDisabled,
    title: pullTitle,
    behind: status.upstream ? status.behind : 0,
  }

  const pushDescriptor: NetworkActionDescriptor = {
    action: 'push',
    label: '推送',
    menuLabel: '推送',
    loadingLabel: '正在推送',
    disabled: pushDisabled,
    title: pushTitle,
    ahead: status.upstream ? status.ahead : 0,
  }

  const publishDescriptor: NetworkActionDescriptor = {
    action: 'publish',
    label: '发布',
    menuLabel: '发布分支',
    loadingLabel: '正在发布',
    disabled: publishDisabled,
    title: publishTitle,
  }

  const fetchDescriptor: NetworkActionDescriptor = {
    action: 'fetch',
    label: 'Fetch',
    menuLabel: 'Fetch',
    loadingLabel: '正在 Fetch',
    disabled: fetchDisabled,
    title: fetchTitle,
  }

  let primary: NetworkActionDescriptor
  if (status.branch && hasTracking && trackingRemoteValid) {
    if (status.ahead > 0 && status.behind === 0) primary = pushDescriptor
    else if (status.behind > 0 && status.ahead === 0) primary = pullDescriptor
    else primary = syncDescriptor
  } else if (isUnpublishedBranch) {
    primary = publishDescriptor
  } else if (!blockedByMergeOrConflict && hasValidRemote) {
    primary = fetchDescriptor
  } else {
    primary = syncDescriptor
  }

  const publishOrPush = hasTracking ? pushDescriptor : publishDescriptor
  const allActions: NetworkActionDescriptor[] = [
    syncDescriptor,
    pullDescriptor,
    publishOrPush,
    fetchDescriptor,
  ]

  return {
    primary,
    menu: allActions.filter((item) => item.action !== primary.action),
  }
}
