import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import { REMOVAL_BLOCKER_LABELS } from '../../../shared/contracts'
import type {
  RemovalBlocker,
  RemoveWorktreeResult,
  TerminalSession,
  WorktreeChangeEntry,
  WorktreeCheckout,
  WorktreeRecord,
  WorktreeRemovalCheck,
  WorktreeRemovalFailure,
  WorktreeRemovalSnapshot,
  WorktreeRemovalStrategy,
} from '../../../shared/contracts'
import { projectDirectory, terminalId } from '../../validation'
import { WorktreeError } from './git'
import type { ReadyRepository } from './git'
import type { WorktreeAccess } from './access'
import type { WorktreePaths } from './paths'

const DISCARDABLE_BLOCKERS = new Set<RemovalBlocker>([
  'DIRTY',
  'UNTRACKED_FILES',
  'IGNORED_CONTENT',
])

const OCCUPIED_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])
const OCCUPIED_PATTERN =
  /EBUSY|EPERM|EACCES|ENOTEMPTY|device or resource busy|permission denied|directory not empty|being used by another process|failed to delete/i

function isOccupiedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as {
    code?: unknown
    message?: unknown
    stderr?: unknown
    cause?: { code?: unknown; message?: unknown; stderr?: unknown }
  }
  const code = typeof candidate.code === 'string' ? candidate.code : undefined
  const causeCode = typeof candidate.cause?.code === 'string' ? candidate.cause.code : undefined
  if ((code && OCCUPIED_CODES.has(code)) || (causeCode && OCCUPIED_CODES.has(causeCode)))
    return true
  const texts = [
    typeof candidate.message === 'string' ? candidate.message : '',
    typeof candidate.cause?.message === 'string' ? candidate.cause.message : '',
    Buffer.isBuffer(candidate.stderr) ? candidate.stderr.toString('utf8') : '',
    Buffer.isBuffer(candidate.cause?.stderr) ? candidate.cause.stderr.toString('utf8') : '',
  ]
  return texts.some((text) => OCCUPIED_PATTERN.test(text))
}

function errorSummary(error: unknown): string {
  if (!error) return ''
  const candidate = error as { message?: unknown; cause?: { stderr?: unknown } }
  const stderr = Buffer.isBuffer(candidate.cause?.stderr)
    ? candidate.cause.stderr.toString('utf8').trim()
    : ''
  if (stderr) return stderr
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : ''
}

function blockerLabels(blockers: RemovalBlocker[]): string {
  return [...new Set(blockers)].map((entry) => REMOVAL_BLOCKER_LABELS[entry]).join('、')
}

export class WorktreeRemoval {
  private removalCount = 0
  get removing(): boolean {
    return this.removalCount > 0
  }
  constructor(
    private readonly access: WorktreeAccess,
    private readonly paths: WorktreePaths,
    private readonly initializing: Set<string>,
  ) {}

  private registered(value: string): WorktreeRecord {
    const id = terminalId(value)
    const record = this.access.config.snapshot().worktreeRecords.find((entry) => entry.id === id)
    if (!record) throw new WorktreeError('INVALID_INPUT', 'Worktree 登记不存在，请重新扫描。')
    return record
  }

  private inspectBranchDeletion(record: WorktreeRecord, branch: string) {
    const baseBranch =
      record.origin === 'created' && branch === record.initialBranch && record.baseRef !== 'HEAD'
        ? record.baseRef
        : undefined
    return this.access.git.inspectBranchDeletion(record.projectPath, branch, baseBranch)
  }

  private relatedSessions(record: WorktreeRecord, sessions: TerminalSession[]): TerminalSession[] {
    return sessions.filter((session) => {
      const child = relative(record.path, session.cwd)
      return (
        session.worktreeId === record.id ||
        child === '' ||
        (child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child))
      )
    })
  }

  /**
   * Strict ownership check for physical directory operations.
   * Does not require `.git` inside `record.path` to be intact, so broken managed directories
   * can still be cleaned up safely while never following symlinks or escaping the managed root.
   */
  private async verifyManagedDirectory(
    record: WorktreeRecord,
    repository: ReadyRepository,
  ): Promise<{ ok: boolean; exists: boolean }> {
    let stat: Awaited<ReturnType<typeof lstat>> | undefined
    try {
      stat = await lstat(record.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, exists: true }
    }
    const exists = stat !== undefined
    if (record.origin !== 'created') return { ok: false, exists }
    if (
      this.access.config.snapshot().projects.includes(record.path) ||
      repository.rootPath === record.path
    )
      return { ok: false, exists }
    const parent = dirname(record.path)
    if (dirname(parent) !== normalize(this.access.directory)) return { ok: false, exists }
    let ownsParent = false
    try {
      ownsParent =
        (await this.paths.ownsRepositoryDirectory(parent, record.repoId)) &&
        (await realpath(parent)) === parent
    } catch {
      return { ok: false, exists }
    }
    if (!ownsParent) return { ok: false, exists }
    if (!stat) return { ok: true, exists: false }
    if (!stat.isDirectory() || stat.isSymbolicLink()) return { ok: false, exists: true }
    try {
      const canonical = await projectDirectory(record.path)
      return { ok: canonical === record.path, exists: true }
    } catch {
      return { ok: false, exists: true }
    }
  }

  private async inspectDirectorySnapshot(
    directory: string,
    branch: string | null,
  ): Promise<WorktreeRemovalSnapshot | undefined> {
    const hash = createHash('sha256')
    hash.update(`dir-branch:${branch ?? ''}\0`)
    const entries: WorktreeChangeEntry[] = []
    let count = 0
    try {
      const names = (await readdir(directory)).sort()
      for (const name of names) {
        if (name === '.git') continue
        count++
        try {
          const info = await lstat(join(directory, name))
          hash.update(
            `entry:${name}:${info.mode}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}\0`,
          )
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? 'ERR'
          hash.update(`entry:${name}:${code}\0`)
        }
        if (entries.length < 20) entries.push({ path: name, kind: 'untracked' })
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'ERR'
      if (code === 'ENOENT') return undefined
      hash.update(`readdir:${code}\0`)
    }
    return {
      fingerprint: `dir-v1:${hash.digest('hex')}`,
      head: null,
      branch,
      dirtyCount: 0,
      untrackedCount: count,
      ignoredCount: 0,
      entries,
    }
  }

  private async captureSnapshot(
    path: string,
    branch: string | null,
  ): Promise<{ blockers: RemovalBlocker[]; snapshot: WorktreeRemovalSnapshot } | undefined> {
    try {
      return await this.access.git.inspectRemovalSnapshot(path, branch)
    } catch {
      const snapshot = await this.inspectDirectorySnapshot(path, branch)
      if (snapshot) return { blockers: ['PRUNABLE'], snapshot }
    }
  }

  /**
   * For physical fallback on an existing directory, refuse if the path now resolves to a different
   * valid Git repository (e.g. another project placed at the old path).
   */
  private async verifyPhysicalTargetOwnership(record: WorktreeRecord): Promise<boolean> {
    const inspected = await this.access.git.inspectRepository(record.path)
    if (inspected.status === 'ready')
      return inspected.repoCommonDir === record.repoCommonDir && inspected.rootPath === record.path
    if (inspected.status === 'unsupported') return false
    return true
  }

  async inspectRemoval(value: string, sessions: TerminalSession[]): Promise<WorktreeRemovalCheck> {
    const record = this.registered(value)
    const blockers: WorktreeRemovalCheck['blockers'] = []
    const liveTerminalIds = this.relatedSessions(record, sessions)
      .filter((session) => !session.exited)
      .map((session) => session.id)
    let currentBranch: string | null = null
    let checkout: WorktreeCheckout | null = null
    let branchMerged: boolean | undefined
    let managed = false
    let snapshot: WorktreeRemovalSnapshot | undefined
    if (record.origin !== 'created') blockers.push('UNMANAGED')
    if (this.initializing.has(record.id)) blockers.push('INITIALIZING')
    if (liveTerminalIds.length) blockers.push('RUNNING_SESSIONS')
    try {
      const repository = await this.access.git.requireRepository(record.projectPath)
      if (repository.repoCommonDir !== record.repoCommonDir) blockers.push('OWNERSHIP_MISMATCH')
      const worktree = (await this.access.git.listWorktrees(record.projectPath)).find(
        (entry) => entry.path === record.path,
      )
      if (!worktree) blockers.push('MISSING_OR_UNKNOWN_PATH')
      else {
        currentBranch = worktree.branch
        if (worktree.head) checkout = { branch: worktree.branch, head: worktree.head }
        if (worktree.isMain || worktree.isBare) blockers.push('MAIN_WORKTREE')
        if (worktree.locked) blockers.push('LOCKED')
        if (worktree.prunable) blockers.push('PRUNABLE')
      }
      const managedDir = await this.verifyManagedDirectory(record, repository)
      managed =
        managedDir.ok &&
        managedDir.exists &&
        !worktree?.isMain &&
        !worktree?.isBare &&
        !worktree?.locked
      if (!managedDir.exists) blockers.push('MISSING_OR_UNKNOWN_PATH')
      else if (!managedDir.ok && record.origin === 'created') blockers.push('OWNERSHIP_MISMATCH')
      if (managedDir.exists) {
        try {
          const target = await this.access.git.requireRepository(record.path)
          if (target.repoCommonDir !== record.repoCommonDir || target.rootPath !== record.path) {
            blockers.push('OWNERSHIP_MISMATCH')
            managed = false
          }
        } catch {
          if (record.origin === 'created' && managedDir.ok) {
            blockers.push('PRUNABLE')
          } else {
            blockers.push('OWNERSHIP_MISMATCH')
          }
        }
      }
      if (!blockers.some((entry) => entry !== 'RUNNING_SESSIONS')) {
        const inspected = await this.access.git.inspectRemovalSnapshot(record.path, currentBranch)
        blockers.push(...inspected.blockers)
        snapshot = inspected.snapshot
      } else if (managed && managedDir.exists) {
        snapshot = (await this.captureSnapshot(record.path, currentBranch))?.snapshot
        if (!snapshot) {
          managed = false
          blockers.push('MISSING_OR_UNKNOWN_PATH')
        }
      }
      if (currentBranch) {
        try {
          const branch = await this.inspectBranchDeletion(record, currentBranch)
          if (branch.head === checkout?.head) branchMerged = branch.merged
        } catch {
          // Branch metadata is advisory during inspection.
        }
      }
    } catch (error) {
      blockers.push(
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'MISSING_OR_UNKNOWN_PATH'
          : 'GIT_UNAVAILABLE',
      )
    }
    const uniqueBlockers = [...new Set(blockers)]
    return {
      allowed: uniqueBlockers.length === 0,
      worktreeId: record.id,
      worktreePath: record.path,
      currentBranch,
      checkout,
      branchMerged,
      managed,
      blockers: uniqueBlockers,
      liveTerminalIds,
      snapshot,
    }
  }

  async removeWorktree(
    value: string,
    options: {
      strategy?: WorktreeRemovalStrategy
      expectedCheckout?: WorktreeCheckout | null
      expectedBranchMerged?: boolean
      expectedFingerprint?: string
      deleteBranch?: boolean
      sessions: () => Promise<TerminalSession[]>
      close: (id: string) => Promise<void>
      releaseWatchers?: (path: string) => void | Promise<void>
    },
  ): Promise<RemoveWorktreeResult> {
    const record = this.registered(value)
    const strategy: WorktreeRemovalStrategy = options.strategy ?? 'git'
    const deleteBranch = options.deleteBranch ?? true
    return this.access.withRepositoryLock(record.repoCommonDir, async () => {
      const operationId = randomUUID()
      const started = Date.now()
      let stage = 'preflight'
      let closedSessions = 0
      let gitState = 'not-removed'
      const fail = (failure: WorktreeRemovalFailure): RemoveWorktreeResult => ({
        removed: false,
        strategy,
        operationId,
        failure,
      })
      const checkoutChanged = () =>
        fail({
          kind: 'checkout_changed',
          message:
            closedSessions > 0
              ? '关联终端已关闭，但工作树分支或提交已改变，未执行删除。请重新检查后确认。'
              : '工作树分支或提交已改变，未执行删除。请重新检查后确认。',
          terminalsClosed: closedSessions > 0,
        })
      const lockedFailure = (reason?: string) =>
        fail({
          kind: 'hard_blocked',
          message: reason
            ? `工作树已被 Git 锁定（${reason}），未执行删除。`
            : '工作树已被 Git 锁定，未执行删除。',
          blockers: ['LOCKED'],
          terminalsClosed: closedSessions > 0,
        })
      const missingDirectory = () =>
        fail({
          kind: 'hard_blocked',
          message: '工作树目录已不存在；Cota 工作区和本地分支已保留。',
          blockers: ['MISSING_OR_UNKNOWN_PATH'],
          terminalsClosed: closedSessions > 0,
        })
      const matchesCheckout = (
        expected: WorktreeCheckout | null,
        actual: WorktreeCheckout | null | undefined,
      ) => expected?.branch === actual?.branch && expected?.head === actual?.head
      this.removalCount++
      try {
        this.access.config.assertWritable()
        if (JSON.stringify(this.registered(record.id)) !== JSON.stringify(record))
          throw new WorktreeError('REPOSITORY_UNAVAILABLE', '登记已改变，请重新扫描。')

        if (this.initializing.has(record.id)) {
          return fail({
            kind: 'initializing',
            message: '工作树正在初始化，请等待完成或停止初始化后再删除。',
            blockers: ['INITIALIZING'],
          })
        }

        if (record.origin !== 'created') {
          return fail({
            kind: 'hard_blocked',
            message: '该工作树为外部关联目录，Cota 不会删除其本地文件夹。',
            blockers: ['UNMANAGED'],
          })
        }

        let repository: ReadyRepository
        try {
          repository = await this.access.git.requireRepository(record.projectPath)
        } catch (error) {
          return fail({
            kind: 'hard_blocked',
            message: `无法访问主仓库：${errorSummary(error)}`,
            blockers: ['GIT_UNAVAILABLE'],
          })
        }

        if (repository.repoCommonDir !== record.repoCommonDir) {
          return fail({
            kind: 'hard_blocked',
            message: '主仓库身份已改变，无法确认工作树归属，未执行删除。',
            blockers: ['OWNERSHIP_MISMATCH'],
          })
        }

        const worktrees = await this.access.git.listWorktrees(record.projectPath).catch((error) => {
          throw new WorktreeError(
            'GIT_COMMAND_FAILED',
            `无法读取 Git 工作树列表：${errorSummary(error)}`,
          )
        })
        const worktree = worktrees.find((entry) => entry.path === record.path)
        const initialCheckout = worktree?.head
          ? { branch: worktree.branch, head: worktree.head }
          : null
        const expectedCheckout =
          options.expectedCheckout === undefined ? initialCheckout : options.expectedCheckout
        if (!matchesCheckout(expectedCheckout, initialCheckout)) return checkoutChanged()
        const recheckWorktree = async () => {
          const entries = await this.access.git.listWorktrees(record.projectPath)
          const latest = entries.find((entry) => entry.path === record.path)
          if (latest?.locked) return lockedFailure(latest.lockReason)
          if (!matchesCheckout(expectedCheckout, latest)) return checkoutChanged()
        }
        if (worktree?.isMain || worktree?.isBare) {
          return fail({
            kind: 'hard_blocked',
            message: '主工作树或 bare 仓库不可删除。',
            blockers: ['MAIN_WORKTREE'],
          })
        }
        if (worktree?.locked) return lockedFailure(worktree.lockReason)

        const managedDir = await this.verifyManagedDirectory(record, repository)
        if (!managedDir.ok) {
          return fail({
            kind: 'hard_blocked',
            message: '目标路径未通过托管目录安全校验，已拒绝删除。',
            blockers: ['OWNERSHIP_MISMATCH'],
          })
        }

        if (!managedDir.exists) return missingDirectory()

        if (
          (strategy === 'physical' || !worktree || worktree.prunable) &&
          !(await this.verifyPhysicalTargetOwnership(record))
        ) {
          return fail({
            kind: 'hard_blocked',
            message: '目标路径现属于其他 Git 仓库，已拒绝物理删除。',
            blockers: ['OWNERSHIP_MISMATCH'],
          })
        }

        if (!worktree && strategy !== 'physical') {
          const captured = await this.captureSnapshot(record.path, null)
          if (!captured) return missingDirectory()
          return fail({
            kind: 'git_remove_failed',
            message: '目录仍在磁盘上，但已不在 Git 工作树列表中，常规 Git 清理无法执行。',
            blockers: ['MISSING_OR_UNKNOWN_PATH'],
            snapshot: captured.snapshot,
            canForceDelete: true,
          })
        }

        if (worktree?.prunable && strategy !== 'physical') {
          const captured = await this.captureSnapshot(record.path, worktree.branch)
          if (!captured) return missingDirectory()
          return fail({
            kind: 'git_remove_failed',
            message: 'Git 工作树元数据异常，常规 Git 清理无法执行。',
            blockers: ['PRUNABLE'],
            snapshot: captured.snapshot,
            canForceDelete: true,
          })
        }

        const currentBranch = initialCheckout?.branch ?? null
        if (deleteBranch && currentBranch) {
          const branch = await this.inspectBranchDeletion(record, currentBranch).catch(
            () => undefined,
          )
          if (options.expectedBranchMerged === true && branch?.merged === false) {
            return fail({
              kind: 'checkout_changed',
              message:
                '合并基准已变化，当前本地分支现包含未合并提交，未执行删除。请重新检查后确认。',
            })
          }
        }

        if (strategy !== 'physical') {
          let targetRepo: ReadyRepository
          try {
            targetRepo = await this.access.git.requireRepository(record.path)
          } catch (error) {
            const captured = await this.captureSnapshot(record.path, currentBranch)
            if (!captured) return missingDirectory()
            return fail({
              kind: 'git_remove_failed',
              message: `工作树 Git 元数据不可读取（${errorSummary(error)}），可尝试物理删除文件夹。`,
              blockers: ['PRUNABLE'],
              snapshot: captured.snapshot,
              canForceDelete: true,
            })
          }
          if (
            targetRepo.repoCommonDir !== record.repoCommonDir ||
            targetRepo.rootPath !== record.path
          ) {
            return fail({
              kind: 'hard_blocked',
              message: '工作树目录对应的 Git 仓库归属不匹配，已拒绝删除。',
              blockers: ['OWNERSHIP_MISMATCH'],
            })
          }
        }

        const checkGitContent = async () => {
          const { blockers, snapshot } = await this.access.git.inspectRemovalSnapshot(
            record.path,
            currentBranch,
          )
          const terminalsClosed = closedSessions > 0
          if (blockers.includes('POPULATED_SUBMODULE')) {
            return fail({
              kind: 'git_remove_failed',
              message: '工作树包含已初始化的子模块，常规 Git 清理未完成。',
              blockers,
              snapshot,
              terminalsClosed,
              canForceDelete: true,
            })
          }
          const dirty = blockers.filter((entry) => DISCARDABLE_BLOCKERS.has(entry))
          if (dirty.length) {
            return fail({
              kind: 'dirty_worktree',
              message: `工作树${blockerLabels(dirty)}，常规清理未完成。`,
              blockers: dirty,
              snapshot,
              terminalsClosed,
              canForceDelete: true,
            })
          }
        }
        const checkPhysicalSnapshot = async () => {
          const captured = await this.captureSnapshot(record.path, currentBranch)
          if (!captured) return missingDirectory()
          const { blockers, snapshot } = captured
          if (snapshot.fingerprint !== options.expectedFingerprint) {
            return fail({
              kind: 'snapshot_changed',
              message: options.expectedFingerprint
                ? '确认期间工作树内容已变化，未执行删除。请核对最新内容后再次确认。'
                : '请核对当前工作树内容后再强制删除。',
              blockers,
              snapshot,
              changedSinceSnapshot: true,
              terminalsClosed: closedSessions > 0,
            })
          }
        }

        // Detect dirty content and stale confirmations before closing terminals.
        const contentFailure =
          strategy === 'git' ? await checkGitContent() : await checkPhysicalSnapshot()
        if (contentFailure) return contentFailure
        const beforeStopFailure = await recheckWorktree()
        if (beforeStopFailure) return beforeStopFailure

        stage = 'stop-sessions'
        await options.releaseWatchers?.(record.path)
        try {
          for (const session of this.relatedSessions(record, await options.sessions())) {
            await options.close(session.id)
            closedSessions++
          }
        } catch (error) {
          return fail({
            kind: 'occupied',
            message: `关闭关联终端失败：${errorSummary(error)}`,
            terminalsClosed: closedSessions > 0,
          })
        }
        if (this.relatedSessions(record, await options.sessions()).length) {
          return fail({
            kind: 'occupied',
            message: '仍有运行中的关联终端未能结束，目录和登记已保留。',
            terminalsClosed: closedSessions > 0,
          })
        }

        let removalError: unknown
        if (strategy === 'physical') {
          stage = 'physical-remove'
          const rechecked = await this.verifyManagedDirectory(record, repository)
          if (!rechecked.ok) {
            return fail({
              kind: 'hard_blocked',
              message: '目标路径状态已改变，未通过安全校验，已中止物理删除。',
              blockers: ['OWNERSHIP_MISMATCH'],
              terminalsClosed: closedSessions > 0,
            })
          }
          if (!rechecked.exists) return missingDirectory()
          if (!(await this.verifyPhysicalTargetOwnership(record))) {
            return fail({
              kind: 'hard_blocked',
              message: '目标路径现属于其他 Git 仓库，已中止物理删除。',
              blockers: ['OWNERSHIP_MISMATCH'],
              terminalsClosed: closedSessions > 0,
            })
          }
          const failure = await checkPhysicalSnapshot()
          if (failure) return failure
          const recheckFailure = await recheckWorktree()
          if (recheckFailure) return recheckFailure
          try {
            await rm(record.path, {
              recursive: true,
              force: true,
              maxRetries: 2,
              retryDelay: 100,
            })
          } catch (error) {
            removalError = error
          }
        } else {
          stage = 'git-remove'
          // Git itself does not protect ignored files written on terminal exit.
          const failure = await checkGitContent()
          if (failure) return failure
          const recheckFailure = await recheckWorktree()
          if (recheckFailure) return recheckFailure
          try {
            await this.access.git.removeWorktree(record.projectPath, record.path)
          } catch (error) {
            removalError = error
          }
        }

        stage = 'verify'
        let exists = true
        try {
          await lstat(record.path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') exists = false
          else removalError ??= error
        }

        let listed = await this.access.git.listWorktrees(record.projectPath).catch(() => {
          throw new WorktreeError(
            'GIT_COMMAND_FAILED',
            '删除后无法确认 Git 状态；登记保留，请重新扫描。',
            { operationId, path: record.path, gitState: 'unknown' },
          )
        })
        if (!exists && listed.some((entry) => entry.path === record.path)) {
          // Unregister only the removed path; repo-wide prune can drop other worktrees.
          try {
            await this.access.git.removeWorktree(record.projectPath, record.path)
          } catch (error) {
            removalError ??= error
          }
          listed = await this.access.git.listWorktrees(record.projectPath).catch(() => listed)
        }

        if (!exists && listed.some((entry) => entry.path === record.path)) {
          return fail({
            kind: 'git_remove_failed',
            message: '工作树目录已删除，但 Git 工作树登记仍存在；Cota 工作区和本地分支已保留。',
            directoryRemoved: true,
            terminalsClosed: closedSessions > 0,
          })
        }

        if (exists) {
          if (strategy === 'git') {
            const failure = await checkGitContent().catch(() => undefined)
            if (failure) return failure
          }

          const captured = await this.captureSnapshot(record.path, currentBranch)
          if (!captured) return missingDirectory()
          const latestSnapshot = captured.snapshot

          if (isOccupiedError(removalError)) {
            return fail({
              kind: 'occupied',
              message:
                strategy === 'physical'
                  ? '文件夹仍被外部程序占用，未能删除。'
                  : '目录可能被程序占用导致 Git 清理失败，可尝试物理删除文件夹。',
              snapshot: latestSnapshot,
              terminalsClosed: closedSessions > 0,
              canForceDelete: strategy === 'git',
            })
          }

          const detail = errorSummary(removalError)
          return fail({
            kind: 'git_remove_failed',
            message: detail
              ? `${strategy === 'physical' ? '物理删除未完成' : 'Git 清理未完成'}：${detail}`
              : `${strategy === 'physical' ? '物理删除未完成' : 'Git 清理未完成'}，工作树目录仍存在。`,
            snapshot: latestSnapshot,
            terminalsClosed: closedSessions > 0,
            canForceDelete: strategy === 'git',
          })
        }

        gitState = 'removed'
        stage = 'persist'
        try {
          await this.access.config.forgetWorktree(record.id)
        } catch {
          return fail({
            kind: 'config_persist_failed',
            message: '工作树目录已删除，但 Cota 未能保存工作区登记的变更。',
            directoryRemoved: true,
            terminalsClosed: closedSessions > 0,
          })
        }

        stage = 'branch'
        if (deleteBranch && currentBranch) {
          const latestBranch = await this.inspectBranchDeletion(record, currentBranch).catch(
            () => undefined,
          )
          if (!latestBranch) {
            return {
              removed: true,
              strategy,
              branchRetained: true,
              warning: '工作树目录已删除，但无法确认本地分支状态，分支已保留。',
              operationId,
            }
          }
          if (latestBranch.head !== expectedCheckout?.head) {
            return {
              removed: true,
              strategy,
              branchRetained: true,
              warning: '工作树目录已删除，但本地分支在删除期间已有新提交，分支已保留。',
              operationId,
            }
          }
          if (options.expectedBranchMerged === true && !latestBranch.merged) {
            return {
              removed: true,
              strategy,
              branchRetained: true,
              warning: '工作树目录已删除，但本地分支已变为未合并状态，分支已保留。',
              operationId,
            }
          }
          try {
            await this.access.git.deleteBranch(
              record.projectPath,
              currentBranch,
              !latestBranch.merged,
              latestBranch.head,
              latestBranch.localBase,
            )
          } catch {
            return {
              removed: true,
              strategy,
              branchRetained: true,
              warning: '工作树目录已删除，但本地分支未能删除，分支已保留。',
              operationId,
            }
          }
        }

        stage = 'removed'
        return {
          removed: true,
          strategy,
          branchRetained: !deleteBranch || !currentBranch,
          warning: removalError ? '清理命令曾返回错误，但复核确认目录已删除。' : undefined,
          operationId,
        }
      } finally {
        this.removalCount--
        console.info('[worktree]', {
          operation: 'remove',
          strategy,
          operationId,
          path: record.path,
          repoCommonDir: record.repoCommonDir,
          stage,
          closedSessions,
          gitState,
          duration: Date.now() - started,
        })
      }
    })
  }
}
