import { gitAvailable, linkDirectory } from './helpers/git'
import {
  git,
  init,
  input,
  removalOptions,
  worktreeTestDirectory,
  worktreeTestRepository,
} from './helpers/worktrees'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfigStore } from '../src/main/settings/config-store'
import { GitService, WorktreeError, gitEnvironment } from '../src/main/git/worktrees/git'
import { WorktreeManager } from '../src/main/git/worktrees/manager'
import { isWindows } from '../src/main/system/platform'
import { DEFAULT_CONFIG } from '../src/shared/contracts'
import type { TerminalSession, WorktreeRecord } from '../src/shared/contracts'
import { worktreeBranchSegment } from '../src/shared/worktree-names'

const service = new GitService()
let root: string
let repo: string
let config: ConfigStore
let manager: WorktreeManager
describe.skipIf(!gitAvailable)('Worktree integration (requires Git)', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    root = await worktreeTestDirectory()
    ;({ repo, config, manager } = await worktreeTestRepository(root))
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  describe('Main-authorized workspace and Worktree lifecycle', () => {
    it('uses the exact Main preview and atomically persists registry plus workspace before returning', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0)
      const before = config.snapshot()
      const suggested = await manager.suggestName(repo)
      expect(suggested).toEqual({ name: 'mercury', branchPrefix: 'cota-test' })
      expect(await manager.suggestName(repo)).toEqual(suggested)
      expect(config.snapshot()).toEqual(before)
      await git(repo, 'config', 'user.name', '')
      await expect(manager.suggestName(repo)).rejects.toThrow('git config user.name')
      await git(repo, 'config', 'user.name', 'Cota Test')
      await git(repo, 'branch', 'cota-test')
      await expect(manager.suggestName(repo)).rejects.toMatchObject({ code: 'BRANCH_EXISTS' })
      await git(repo, 'branch', '-D', 'cota-test')
      await git(repo, 'branch', 'cota-test/mercury/task')
      expect(await manager.suggestName(repo)).toEqual({ name: 'venus', branchPrefix: 'cota-test' })
      const creationInput = {
        ...input(repo),
        branchName: `${suggested.branchPrefix}/${worktreeBranchSegment(input(repo).name)}`,
      }
      const plan = await manager.planWorktree(creationInput)
      await mkdir(join(dirname(plan.path), 'venus'))
      const result = await manager.createWorktree({ ...creationInput, planId: plan.id })
      expect(result.record.initialBranch).toBe('cota-test/功能-工作区')
      await config.reserveWorktreeName(result.record.repoId, 'earth')
      expect(await manager.suggestName(repo)).toEqual({ name: 'mars', branchPrefix: 'cota-test' })
      expect(result.record.path).toBe(plan.path)
      expect(result.record.id).toBe(plan.id)
      expect(plan.path).toBe(join(root, '.cota-dev', 'worktrees', '项目-空格', '功能-工作区'))
      const loaded = await new ConfigStore(
        join(root, 'config.json'),
        join(root, 'workspace.json'),
      ).load()
      expect(loaded.config.layout?.workspaces).toEqual([
        expect.objectContaining({ kind: 'local', projectPath: repo }),
        result.workspace,
      ])
      expect(loaded.config.worktreeRecords).toEqual([result.record])
      await expect(
        manager.createWorktree({ ...input(repo, 'other'), planId: plan.id }),
      ).rejects.toThrow('计划已失效')
      expect(await service.listWorktrees(repo)).toHaveLength(2)
    }, 15000)
    it('revalidates preview parents before Git writes and never follows a replaced symlink', async () => {
      const plan = await manager.planWorktree(input(repo))
      const outside = join(root, 'outside')
      await mkdir(outside)
      await rm(dirname(plan.path), { recursive: true })
      await linkDirectory(outside, dirname(plan.path))
      await expect(
        manager.createWorktree({ ...input(repo), planId: plan.id }),
      ).rejects.toMatchObject({ code: 'PATH_CONFLICT' })
      expect(await service.listWorktrees(repo)).toHaveLength(1)
      expect(await git(repo, 'branch', '--list', 'feature/中文')).toBe('')
      expect(config.snapshot().worktreeRecords).toEqual([])
    })
    it('does not consume suffixes just by previewing and revalidates competing previews at creation', async () => {
      const [first, second] = await Promise.all([
        manager.planWorktree(input(repo, 'first')),
        manager.planWorktree(input(repo, 'second')),
      ])
      expect(second.path).toBe(first.path)
      const { record } = await manager.createWorktree({ ...input(repo, 'first'), planId: first.id })
      await expect(
        manager.createWorktree({ ...input(repo, 'second'), planId: second.id }),
      ).rejects.toMatchObject({ code: 'PATH_CONFLICT' })
      const retry = await manager.planWorktree(input(repo, 'second'))
      expect(retry.path).toBe(`${first.path}-2`)
      await manager.removeWorktree(record.id, removalOptions())
      const result = await manager.createWorktree({ ...input(repo, 'second'), planId: retry.id })
      expect(result.record.path).toBe(retry.path)
    }, 15000)
    it('rejects an occupied preview without changing paths, branches or existing files', async () => {
      const plan = await manager.planWorktree(input(repo))
      await mkdir(plan.path)
      await writeFile(join(plan.path, 'keep.txt'), 'keep')
      await expect(
        manager.createWorktree({ ...input(repo), planId: plan.id }),
      ).rejects.toMatchObject({ code: 'PATH_CONFLICT' })
      expect(await readFile(join(plan.path, 'keep.txt'), 'utf8')).toBe('keep')
      expect(await git(repo, 'branch', '--list', 'feature/中文')).toBe('')
      expect(config.snapshot().worktreeRecords).toEqual([])
    })
    it('skips empty directories, files, dangling symlinks and missing Git-registered paths', async () => {
      const parent = dirname((await manager.planWorktree({ ...input(repo), name: 'preview' })).path)
      const first = join(parent, 'feature')
      await mkdir(first)
      await writeFile(`${first}-2`, 'keep')
      await linkDirectory(join(root, 'missing'), `${first}-3`)
      await git(repo, 'worktree', 'add', '-b', 'external', `${first}-4`)
      await rm(`${first}-4`, { recursive: true })
      const result = await manager.createWorktree({ ...input(repo), name: 'feature' })
      expect(result.record.path).toBe(`${first}-5`)
      expect(await readFile(`${first}-2`, 'utf8')).toBe('keep')
      expect((await lstat(`${first}-3`)).isSymbolicLink()).toBe(true)
    })
    it('keeps missing registry paths reserved even after Git prunes them', async () => {
      const { record } = await manager.createWorktree(input(repo))
      await rm(record.path, { recursive: true })
      await git(repo, 'worktree', 'prune')
      const result = await manager.createWorktree(input(repo, 'second'))
      expect(result.record.path).toBe(`${record.path}-2`)
      expect(config.snapshot().worktreeRecords).toHaveLength(2)
    })
    it('resolves stored bindings, rejects a forged directory and never falls back after path loss', async () => {
      const { record, workspace } = await manager.createWorktree(input(repo))
      const target = { projectPath: repo, workspaceId: workspace.id, cwd: repo }
      expect(
        await manager.withProjectTarget(repo, (value) => {
          try {
            return Promise.resolve(value.cwd)
          } catch (cause) {
            return Promise.reject(cause)
          }
        }),
      ).toBe(repo)
      await expect(manager.withProjectTarget(record.path, async () => {})).rejects.toThrow(
        '请先打开项目',
      )
      expect(await manager.withTerminalTarget(target, (value) => value)).toMatchObject({
        cwd: record.path,
        workspaceKind: 'git-worktree',
        worktreeId: record.id,
      })
      await expect(
        manager.withTerminalTarget({ ...target, workspaceId: randomUUID() }, async () => {}),
      ).rejects.toThrow('工作区未保存')
      await git(record.path, 'switch', '--detach')
      expect(await manager.withTerminalTarget(target, (value) => value.cwd)).toBe(record.path)
      await rm(record.path, { recursive: true })
      const spawn = vi.fn()
      await expect(manager.withTerminalTarget(target, spawn)).rejects.toThrow()
      expect(spawn).not.toHaveBeenCalled()
    })
    it('removes project layout without deleting worktree provenance and safely relinks it', async () => {
      const { record, workspace } = await manager.createWorktree(input(repo))
      await config.removeProject(repo)
      expect(config.snapshot().layout?.workspaces).toEqual([])
      expect(config.snapshot().worktreeRecords).toEqual([record])
      expect(await readFile(join(record.path, 'example.txt'), 'utf8')).toBe('initial\n')
      const base = await config.addProject(repo)
      const reopened = await manager.linkWorktree(repo, record.path)
      expect(reopened.record).toEqual(record)
      expect(reopened.workspace.id).not.toBe(workspace.id)
      await expect(
        config.saveLayout({
          workspaces: [workspace],
          tabs: [],
          selectedWorkspaces: {},
          activeTabs: {},
        }),
      ).rejects.toThrow('Main')
      expect(config.snapshot().layout?.workspaces).toEqual([base, reopened.workspace])
    })
    it('links external worktrees without granting deletion rights and never links the main directory', async () => {
      const external = join(root, 'mercury')
      await git(repo, 'worktree', 'add', '-b', 'external', external)
      const linked = await manager.linkWorktree(repo, external)
      expect(linked.record.origin).toBe('linked')
      expect((await manager.inspectRemoval(linked.record.id, [])).blockers).toContain('UNMANAGED')
      await expect(manager.linkWorktree(repo, repo)).rejects.toThrow('linked Worktree')
      const options = removalOptions()
      await writeFile(join(external, 'untracked'), 'keep')
      expect(await manager.removeWorktree(linked.record.id, options)).toMatchObject({
        removed: false,
        failure: {
          kind: 'hard_blocked',
          blockers: ['UNMANAGED'],
        },
      })
      expect(
        await manager.removeWorktree(linked.record.id, removalOptions('physical')),
      ).toMatchObject({
        removed: false,
        failure: {
          kind: 'hard_blocked',
          blockers: ['UNMANAGED'],
        },
      })
      expect(await readFile(join(external, 'untracked'), 'utf8')).toBe('keep')
      await rm(join(external, 'untracked'))
      expect(await readFile(join(external, 'example.txt'), 'utf8')).toBe('initial\n')
      expect(await service.listWorktrees(repo)).toHaveLength(2)
      expect(config.snapshot().worktreeRecords).toEqual([linked.record])
      await git(repo, 'worktree', 'remove', external)
      vi.spyOn(Math, 'random').mockReturnValue(0)
      expect(await manager.suggestName(repo)).toEqual({ name: 'venus', branchPrefix: 'cota-test' })
    })
    it('deletes a clean created worktree along with its branch by default', async () => {
      const { record } = await manager.createWorktree({ ...input(repo), name: 'mercury' })
      expect((await manager.inspectRemoval(record.id, [])).allowed).toBe(true)
      expect(
        await manager.removeWorktree(record.id, { ...removalOptions(), deleteBranch: false }),
      ).toMatchObject({
        removed: true,
        branchRetained: true,
      })
      await expect(lstat(record.path)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await service.listWorktrees(repo)).toHaveLength(1)
      expect(await git(repo, 'branch', '--list', 'feature/中文')).toContain('feature/中文')
      expect(config.snapshot().worktreeRecords).toEqual([])
      expect(config.snapshot().layout?.workspaces).toEqual([
        expect.objectContaining({ kind: 'local', projectPath: repo }),
      ])
      const restored = new ConfigStore(join(root, 'config.json'), join(root, 'workspace.json'))
      await restored.load()
      await restored.removeProject(repo)
      await restored.addProject(repo)
      const restarted = new WorktreeManager(restored, join(root, '.cota-dev', 'worktrees'))
      vi.spyOn(Math, 'random').mockReturnValue(0)
      expect(await restarted.suggestName(repo)).toEqual({
        name: 'venus',
        branchPrefix: 'cota-test',
      })
      const retry = await restarted.planWorktree({ ...input(repo, 'next'), name: 'mercury' })
      expect(retry.path).toBe(`${record.path}-2`)
      const merged = await restarted.createWorktree(input(repo, 'merged'))
      const inspect = await restarted.inspectRemoval(merged.record.id, [])
      expect(inspect).toMatchObject({ currentBranch: 'merged', branchMerged: true, managed: true })
      expect(await restarted.removeWorktree(merged.record.id, removalOptions())).toMatchObject({
        removed: true,
        branchRetained: false,
      })
      expect(await git(repo, 'branch', '--list', 'merged')).toBe('')
    }, 15000)
    it.each([
      ['DIRTY', 'example.txt', 'changed'],
      ['UNTRACKED_FILES', 'untracked', 'keep'],
      ['IGNORED_CONTENT', 'ignored', 'keep ignored'],
    ] as const)(
      'stops L1 git removal on %s without closing terminals and offers force deletion',
      async (blocker, name, content) => {
        const { record } = await manager.createWorktree(input(repo))
        const options = removalOptions('git')
        if (blocker === 'IGNORED_CONTENT')
          await writeFile(join(repo, '.git', 'info', 'exclude'), 'ignored\n')
        await writeFile(join(record.path, name), content)
        expect((await manager.inspectRemoval(record.id, [])).blockers).toContain(blocker)
        expect(await manager.removeWorktree(record.id, options)).toMatchObject({
          removed: false,
          failure: {
            kind: 'dirty_worktree',
            blockers: [blocker],
            canForceDelete: true,
          },
        })
        expect(await readFile(join(record.path, name), 'utf8')).toBe(content)
        expect(options.close).not.toHaveBeenCalled()
      },
      15000,
    )

    it('blocks deletion of a locked worktree even when locked while closing terminals', async () => {
      const { record, workspace } = await manager.createWorktree(input(repo))
      await git(repo, 'worktree', 'lock', '--reason', 'keep', record.path)
      expect((await manager.inspectRemoval(record.id, [])).blockers).toContain('LOCKED')
      for (const strategy of ['git', 'physical'] as const) {
        expect(await manager.removeWorktree(record.id, removalOptions(strategy))).toMatchObject({
          removed: false,
          failure: {
            kind: 'hard_blocked',
            blockers: ['LOCKED'],
          },
        })
      }
      await git(repo, 'worktree', 'unlock', record.path)
      const check = await manager.inspectRemoval(record.id, [])
      const options = removalOptions('physical')
      options.sessions.mockResolvedValueOnce([
        {
          id: randomUUID(),
          projectPath: repo,
          workspaceId: workspace.id,
          cwd: record.path,
          workspaceKind: 'git-worktree',
          worktreeId: record.id,
          repoCommonDir: record.repoCommonDir,
          cols: 80,
          rows: 24,
          exited: false,
        },
      ])
      options.close.mockImplementationOnce(async () => {
        await git(repo, 'worktree', 'lock', record.path)
      })
      expect(
        await manager.removeWorktree(record.id, {
          ...options,
          expectedCheckout: check.checkout,
          expectedFingerprint: check.snapshot!.fingerprint,
        }),
      ).toMatchObject({
        removed: false,
        failure: { kind: 'hard_blocked', blockers: ['LOCKED'], terminalsClosed: true },
      })
      expect(await readFile(join(record.path, 'example.txt'), 'utf8')).toBe('initial\n')
      expect(config.snapshot().worktreeRecords).toEqual([record])
    }, 15000)

    it('removes staged, untracked and ignored contents by physical deletion only after confirming the current snapshot', async () => {
      const { record } = await manager.createWorktree(input(repo))
      await writeFile(join(repo, '.git', 'info', 'exclude'), 'ignored\n')
      await writeFile(join(record.path, 'example.txt'), 'staged change')
      await git(record.path, 'add', 'example.txt')
      await writeFile(join(record.path, 'untracked'), 'discard')
      await writeFile(join(record.path, 'ignored'), 'discard ignored')
      const check = await manager.inspectRemoval(record.id, [])
      expect(check).toMatchObject({
        blockers: expect.arrayContaining(['DIRTY', 'UNTRACKED_FILES', 'IGNORED_CONTENT']),
        snapshot: {
          dirtyCount: 1,
          untrackedCount: 1,
          ignoredCount: 1,
          fingerprint: expect.stringMatching(/^git-v1:/),
        },
      })
      const firstFingerprint = check.snapshot!.fingerprint
      // Adding another untracked file keeps the same blocker category, but must be caught by fingerprint check.
      await writeFile(join(record.path, 'added-before-confirm.txt'), 'keep me')
      const staleAttempt = await manager.removeWorktree(record.id, {
        ...removalOptions('physical'),
        expectedCheckout: check.checkout,
        expectedFingerprint: firstFingerprint,
      })
      expect(staleAttempt).toMatchObject({
        removed: false,
        failure: {
          kind: 'snapshot_changed',
          changedSinceSnapshot: true,
          snapshot: {
            untrackedCount: 2,
            entries: expect.arrayContaining([
              { path: 'added-before-confirm.txt', kind: 'untracked' },
            ]),
          },
        },
      })
      expect(staleAttempt.failure?.canForceDelete).toBeFalsy()
      expect(await readFile(join(record.path, 'added-before-confirm.txt'), 'utf8')).toBe('keep me')
      const sibling = join(root, 'sibling')
      await git(repo, 'worktree', 'add', '-b', 'sibling', sibling)
      await rm(sibling, { recursive: true })
      expect(
        await manager.removeWorktree(record.id, {
          ...removalOptions('physical'),
          expectedCheckout: check.checkout,
          expectedFingerprint: staleAttempt.failure!.snapshot!.fingerprint,
        }),
      ).toMatchObject({
        removed: true,
        strategy: 'physical',
        branchRetained: false,
      })
      await expect(lstat(record.path)).rejects.toMatchObject({ code: 'ENOENT' })
      const listed = await service.listWorktrees(repo)
      expect(listed.some((worktree) => worktree.path === record.path)).toBe(false)
      expect(listed).toContainEqual(expect.objectContaining({ path: sibling, prunable: true }))
      expect(await git(repo, 'branch', '--list', 'feature/中文')).toBe('')
      expect(config.snapshot().worktreeRecords).toEqual([])
    }, 15000)
    it('supports physical fallback for populated submodules', async () => {
      const module = join(root, 'module')
      await init(module)
      await git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', module, 'module')
      await git(repo, 'commit', '-am', 'module')
      const { record } = await manager.createWorktree(input(repo))
      await git(record.path, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init')
      expect(await git(record.path, 'status', '--porcelain')).toBe('')
      expect((await manager.inspectRemoval(record.id, [])).blockers).toContain(
        'POPULATED_SUBMODULE',
      )
      const subResult = await manager.removeWorktree(record.id, removalOptions('git'))
      expect(subResult).toMatchObject({
        removed: false,
        failure: {
          kind: 'git_remove_failed',
          blockers: ['POPULATED_SUBMODULE'],
          canForceDelete: true,
        },
      })
      // Physical removal requires an explicit snapshot fingerprint for an existing directory.
      expect(await manager.removeWorktree(record.id, removalOptions('physical'))).toMatchObject({
        removed: false,
        failure: {
          kind: 'snapshot_changed',
          changedSinceSnapshot: true,
        },
      })
      expect(
        await manager.removeWorktree(record.id, {
          ...removalOptions('physical'),
          expectedFingerprint: subResult.failure!.snapshot!.fingerprint,
        }),
      ).toMatchObject({
        removed: true,
        strategy: 'physical',
        branchRetained: false,
      })
      await expect(lstat(record.path)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await service.listWorktrees(repo)).toHaveLength(1)
      expect(await git(repo, 'branch', '--list', 'feature/中文')).toBe('')
    }, 15000)
    it('blocks wrong environment ownership, main roots and symlink replacements even on physical strategy', async () => {
      const { record } = await manager.createWorktree(input(repo))
      const release = new WorktreeManager(config, join(root, '.cota', 'worktrees'))
      expect((await release.inspectRemoval(record.id, [])).blockers).toContain('OWNERSHIP_MISMATCH')
      await config.registerWorktree({ ...record, id: randomUUID(), path: repo })
      expect(
        (await manager.inspectRemoval(config.snapshot().worktreeRecords[1].id, [])).blockers,
      ).toContain('MAIN_WORKTREE')
      await rm(record.path, { recursive: true })
      await linkDirectory(repo, record.path)
      expect((await manager.inspectRemoval(record.id, [])).blockers).toContain('OWNERSHIP_MISMATCH')
      expect(await manager.removeWorktree(record.id, removalOptions('physical'))).toMatchObject({
        removed: false,
        failure: {
          kind: 'hard_blocked',
          blockers: ['OWNERSHIP_MISMATCH'],
        },
      })
      expect(await readFile(join(repo, 'example.txt'), 'utf8')).toBe('initial\n')

      // Replacing a missing managed worktree path with a different repository must never be physically deleted.
      await rm(record.path)
      const missingCheck = await manager.inspectRemoval(record.id, [])
      expect(missingCheck.managed).toBe(false)
      expect(missingCheck.snapshot).toBeUndefined()
      await init(record.path)
      await writeFile(join(record.path, 'other-repo.txt'), 'keep other project')
      expect(await manager.removeWorktree(record.id, removalOptions('physical'))).toMatchObject({
        removed: false,
        failure: {
          kind: 'hard_blocked',
          blockers: ['OWNERSHIP_MISMATCH'],
        },
      })
      expect(await readFile(join(record.path, 'other-repo.txt'), 'utf8')).toBe('keep other project')
    }, 15000)
    it('matches sessions by cwd across workspace ids, blocks failed process cleanup and retries cleanly', async () => {
      const { record } = await manager.createWorktree(input(repo))
      const session: TerminalSession = {
        id: randomUUID(),
        projectPath: repo,
        workspaceId: randomUUID(),
        cwd: join(record.path, '..cache'),
        workspaceKind: 'local',
        cols: 80,
        rows: 24,
        exited: false,
      }
      const options = removalOptions('git')
      options.sessions.mockResolvedValue([session])
      expect((await manager.inspectRemoval(record.id, [session])).liveTerminalIds).toEqual([
        session.id,
      ])
      options.close.mockRejectedValueOnce(new Error('process still alive'))
      expect(await manager.removeWorktree(record.id, options)).toMatchObject({
        removed: false,
        failure: {
          kind: 'occupied',
        },
      })
      expect(config.snapshot().worktreeRecords).toEqual([record])
      expect((await manager.scanWorktrees(repo)).entries[0].status).toBe('ready')
      options.close.mockImplementation(() => {
        options.sessions.mockResolvedValue([])
        return Promise.resolve()
      })
      expect(await manager.removeWorktree(record.id, options)).toMatchObject({ removed: true })
      expect(options.releaseWatchers).toHaveBeenCalledWith(record.path)
    }, 15000)
    it('catches new files written while closing terminals during L1 git removal and serializes terminal creation', async () => {
      const { record, workspace } = await manager.createWorktree(input(repo))
      const session: TerminalSession = {
        id: randomUUID(),
        projectPath: repo,
        workspaceId: workspace.id,
        cwd: record.path,
        workspaceKind: 'git-worktree',
        worktreeId: record.id,
        repoCommonDir: record.repoCommonDir,
        cols: 80,
        rows: 24,
        exited: false,
      }
      const options = removalOptions('git')
      options.sessions.mockResolvedValueOnce([session]).mockResolvedValueOnce([])
      options.close.mockImplementationOnce(async () => {
        await writeFile(join(record.path, 'written-on-exit.txt'), 'keep')
      })
      expect(await manager.removeWorktree(record.id, options)).toMatchObject({
        removed: false,
        failure: {
          kind: 'dirty_worktree',
          terminalsClosed: true,
          blockers: ['UNTRACKED_FILES'],
          canForceDelete: true,
        },
      })
      expect(await readFile(join(record.path, 'written-on-exit.txt'), 'utf8')).toBe('keep')
      await rm(join(record.path, 'written-on-exit.txt'))

      // Ignored files written while closing terminals must also be intercepted before L1 git removal.
      await writeFile(join(repo, '.git', 'info', 'exclude'), 'exit-ignored.log\n')
      const ignoredExitOptions = removalOptions('git')
      ignoredExitOptions.sessions.mockResolvedValueOnce([session]).mockResolvedValueOnce([])
      ignoredExitOptions.close.mockImplementationOnce(async () => {
        await writeFile(join(record.path, 'exit-ignored.log'), 'session state')
      })
      expect(await manager.removeWorktree(record.id, ignoredExitOptions)).toMatchObject({
        removed: false,
        failure: {
          kind: 'dirty_worktree',
          terminalsClosed: true,
          blockers: ['IGNORED_CONTENT'],
          canForceDelete: true,
        },
      })
      expect(await readFile(join(record.path, 'exit-ignored.log'), 'utf8')).toBe('session state')
      await rm(join(record.path, 'exit-ignored.log'))

      let release!: () => void
      let entered!: () => void
      const ready = new Promise<void>((resolve) => {
        entered = resolve
      })
      const lockedOptions = removalOptions('git')
      lockedOptions.sessions.mockResolvedValueOnce([session]).mockResolvedValueOnce([])
      lockedOptions.close.mockImplementationOnce(async () => {
        entered()
        await new Promise<void>((resolve) => {
          release = resolve
        })
      })
      const removing = manager.removeWorktree(record.id, lockedOptions)
      await ready
      const start = vi.fn()
      const creating = manager
        .withTerminalTarget({ projectPath: repo, workspaceId: workspace.id }, start)
        .catch((error) => error)
      expect(start).not.toHaveBeenCalled()
      release()
      await removing
      expect(await creating).toBeInstanceOf(Error)
      expect(start).not.toHaveBeenCalled()
      expect(manager.removing).toBe(false)
    }, 15000)
    it('reports persistence partial success, rejects stale checkout and deletes unmerged branches when unchanged', async () => {
      const first = await manager.createWorktree(input(repo))
      vi.spyOn(config, 'forgetWorktree').mockRejectedValueOnce(new Error('disk full'))
      expect(await manager.removeWorktree(first.record.id, removalOptions())).toMatchObject({
        removed: false,
        failure: {
          kind: 'config_persist_failed',
          directoryRemoved: true,
        },
      })
      expect((await manager.scanWorktrees(repo)).entries[0].status).toBe('missing')
      expect(config.snapshot().worktreeRecords).toContainEqual(first.record)

      const { record } = await manager.createWorktree(input(repo, 'unmerged'))
      await writeFile(join(record.path, 'new.txt'), 'work')
      await git(record.path, 'add', 'new.txt')
      await git(record.path, 'commit', '-m', 'unmerged change')
      const inspected = await manager.inspectRemoval(record.id, [])
      expect(inspected).toMatchObject({ currentBranch: 'unmerged', branchMerged: false })
      await git(record.path, 'commit', '--allow-empty', '-m', 'concurrent commit')
      expect(
        await manager.removeWorktree(record.id, {
          ...removalOptions('git'),
          expectedCheckout: inspected.checkout,
        }),
      ).toMatchObject({
        removed: false,
        failure: { kind: 'checkout_changed' },
      })
      expect(await git(repo, 'branch', '--list', 'unmerged')).toContain('unmerged')
      expect((await lstat(record.path)).isDirectory()).toBe(true)

      const second = await manager.createWorktree(input(repo, 'unmerged-2'))
      await git(second.record.path, 'commit', '--allow-empty', '-m', 'unmerged work')
      const secondCheck = await manager.inspectRemoval(second.record.id, [])
      expect(secondCheck.branchMerged).toBe(false)
      expect(
        await manager.removeWorktree(second.record.id, {
          ...removalOptions('git'),
          expectedCheckout: secondCheck.checkout,
        }),
      ).toMatchObject({
        removed: true,
        branchRetained: false,
      })
      expect(await git(repo, 'branch', '--list', 'unmerged-2')).toBe('')
      await expect(lstat(second.record.path)).rejects.toMatchObject({ code: 'ENOENT' })

      // Branch merge state regressing from merged -> unmerged must not silently escalate to -D.
      const third = await manager.createWorktree(input(repo, 'was-merged'))
      await git(third.record.path, 'commit', '--allow-empty', '-m', 'work on branch')
      await git(repo, 'branch', 'temp-upstream', 'was-merged')
      await git(repo, 'branch', '--set-upstream-to=temp-upstream', 'was-merged')
      const mergedCheck = await manager.inspectRemoval(third.record.id, [])
      expect(mergedCheck.branchMerged).toBe(true)
      await git(repo, 'branch', '-D', 'temp-upstream')
      expect(
        await manager.removeWorktree(third.record.id, {
          ...removalOptions('git'),
          expectedCheckout: mergedCheck.checkout,
          expectedBranchMerged: true,
        }),
      ).toMatchObject({
        removed: false,
        failure: { kind: 'checkout_changed' },
      })
      expect(await git(repo, 'branch', '--list', 'was-merged')).toContain('was-merged')
      expect((await lstat(third.record.path)).isDirectory()).toBe(true)
    }, 15000)
    it('checks and safely deletes the original branch against its creation base, not project HEAD', async () => {
      await git(repo, 'branch', 'dev')
      const { record } = await manager.createWorktree({ ...input(repo), baseRef: 'dev' })
      await git(record.path, 'commit', '--allow-empty', '-m', 'work')
      const branch = record.initialBranch!
      await git(repo, 'branch', '-f', 'dev', branch)
      expect((await manager.inspectRemoval(record.id, [])).branchMerged).toBe(true)
      expect(
        await git(record.path, 'for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`),
      ).toBe('\n')

      await git(record.path, 'switch', '-c', 'unrelated')
      expect((await manager.inspectRemoval(record.id, [])).branchMerged).toBe(false)
      await git(record.path, 'switch', branch)
      const check = await manager.inspectRemoval(record.id, [])
      expect(
        await manager.removeWorktree(record.id, {
          ...removalOptions(),
          expectedCheckout: check.checkout,
          expectedBranchMerged: true,
        }),
      ).toMatchObject({ removed: true, branchRetained: false })
      expect(await git(repo, 'branch', '--list', branch)).toBe('')
    })
    it('rejects a switch to a different branch at the same commit before deleting the worktree', async () => {
      const { record } = await manager.createWorktree(input(repo, 'branch-a'))
      const { checkout } = await manager.inspectRemoval(record.id, [])
      await git(record.path, 'switch', '-c', 'branch-b')
      expect((await git(record.path, 'rev-parse', 'HEAD')).trim()).toBe(checkout?.head)
      for (const strategy of ['git', 'physical'] as const) {
        const options = removalOptions(strategy)
        expect(
          await manager.removeWorktree(record.id, { ...options, expectedCheckout: checkout }),
        ).toMatchObject({ removed: false, failure: { kind: 'checkout_changed' } })
        expect(options.close).not.toHaveBeenCalled()
      }
      expect((await lstat(record.path)).isDirectory()).toBe(true)
      const rechecked = await manager.inspectRemoval(record.id, [])
      const options = removalOptions()
      options.releaseWatchers.mockImplementationOnce(async () => {
        await git(record.path, 'switch', 'branch-a')
      })
      expect(
        await manager.removeWorktree(record.id, {
          ...options,
          expectedCheckout: rechecked.checkout,
        }),
      ).toMatchObject({ removed: false, failure: { kind: 'checkout_changed' } })
      expect((await lstat(record.path)).isDirectory()).toBe(true)
      expect(await git(repo, 'branch', '--list', 'branch-b')).toContain('branch-b')
    }, 15000)
    it('recovers after a Git remove error by checking actual disk and Git state and supports broken-directory physical cleanup', async () => {
      const isolated = new GitService()
      const subject = new WorktreeManager(config, join(root, '.cota-dev', 'worktrees'), isolated)
      const { record } = await subject.createWorktree(input(repo))
      const remove = isolated.removeWorktree.bind(isolated)
      vi.spyOn(isolated, 'removeWorktree').mockImplementationOnce(async (...args) => {
        await remove(...args)
        throw new Error('timeout after remove')
      })
      expect(await subject.removeWorktree(record.id, removalOptions())).toMatchObject({
        removed: true,
        warning: expect.any(String),
      })
      expect(config.snapshot().worktreeRecords).toEqual([])
      const next = await subject.createWorktree(input(repo, 'retained'))
      vi.spyOn(isolated, 'deleteBranch').mockRejectedValueOnce(new Error('branch locked'))
      expect(await subject.removeWorktree(next.record.id, removalOptions())).toMatchObject({
        removed: true,
        branchRetained: true,
        warning: expect.any(String),
      })
      expect(await git(repo, 'branch', '--list', 'retained')).toContain('retained')
      await expect(lstat(next.record.path)).rejects.toMatchObject({ code: 'ENOENT' })

      // Force deletion can remove the directory even when its .git file is broken.
      const broken = await subject.createWorktree(input(repo, 'broken-meta'))
      await writeFile(join(broken.record.path, '.git'), 'gitdir: /missing/corrupt\n')
      const brokenResult = await subject.removeWorktree(broken.record.id, removalOptions('git'))
      expect(brokenResult).toMatchObject({
        removed: false,
        failure: {
          kind: 'git_remove_failed',
          canForceDelete: true,
        },
      })
      expect(
        await subject.removeWorktree(broken.record.id, {
          ...removalOptions('physical'),
          expectedFingerprint: brokenResult.failure!.snapshot!.fingerprint,
        }),
      ).toMatchObject({
        removed: true,
        strategy: 'physical',
        branchRetained: false,
      })
      await expect(lstat(broken.record.path)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await service.listWorktrees(repo)).toHaveLength(1)
      expect(await git(repo, 'branch', '--list', 'broken-meta')).toBe('')
    }, 15000)
    it('does not offer force deletion or remove a branch when only Git registration remains', async () => {
      const isolated = new GitService()
      const subject = new WorktreeManager(config, join(root, '.cota-dev', 'worktrees'), isolated)
      const { record } = await subject.createWorktree(input(repo))
      const { checkout, snapshot } = await subject.inspectRemoval(record.id, [])
      const remove = vi.spyOn(isolated, 'removeWorktree')
      remove
        .mockImplementationOnce(async () => {
          await rm(record.path, { recursive: true })
          throw new Error('Git registration cleanup failed')
        })
        .mockRejectedValueOnce(new Error('Git registration cleanup still failed'))

      const result = await subject.removeWorktree(record.id, {
        ...removalOptions('git'),
        expectedCheckout: checkout,
      })
      expect(result).toMatchObject({
        removed: false,
        failure: { kind: 'git_remove_failed', directoryRemoved: true },
      })
      expect(result.failure?.canForceDelete).toBeFalsy()
      for (const strategy of ['git', 'physical'] as const) {
        const retry = await subject.removeWorktree(record.id, {
          ...removalOptions(strategy),
          expectedCheckout: checkout,
          expectedFingerprint: snapshot!.fingerprint,
        })
        expect(retry).toMatchObject({
          removed: false,
          failure: { kind: 'hard_blocked', blockers: ['MISSING_OR_UNKNOWN_PATH'] },
        })
        expect(retry.failure?.canForceDelete).toBeFalsy()
      }
      expect(remove).toHaveBeenCalledTimes(2)
      expect(config.snapshot().worktreeRecords).toContainEqual(record)
      expect(await service.listWorktrees(repo)).toContainEqual(
        expect.objectContaining({ path: record.path, prunable: true }),
      )
      expect(await git(repo, 'branch', '--list', 'feature/中文')).toContain('feature/中文')
    }, 15000)
    it.each(['preflight', 'verification'] as const)(
      'does not offer force deletion when the directory disappears during %s',
      async (stage) => {
        const isolated = new GitService()
        const subject = new WorktreeManager(config, join(root, '.cota-dev', 'worktrees'), isolated)
        const { record } = await subject.createWorktree(input(repo))
        const { checkout } = await subject.inspectRemoval(record.id, [])
        if (stage === 'preflight') {
          const requireRepository = isolated.requireRepository.bind(isolated)
          vi.spyOn(isolated, 'requireRepository').mockImplementation(async (path) => {
            if (path === record.path) await rm(path, { recursive: true })
            return requireRepository(path)
          })
        } else {
          vi.spyOn(isolated, 'removeWorktree').mockImplementationOnce(() => {
            const listWorktrees = isolated.listWorktrees.bind(isolated)
            vi.spyOn(isolated, 'listWorktrees').mockImplementationOnce(async (path) => {
              // The post-delete existence check has already completed at this point.
              await rm(record.path, { recursive: true })
              return listWorktrees(path)
            })
            return Promise.reject(new Error('Git remove failed'))
          })
        }
        const result = await subject.removeWorktree(record.id, {
          ...removalOptions('git'),
          expectedCheckout: checkout,
        })
        expect(result).toMatchObject({
          removed: false,
          failure: { kind: 'hard_blocked', blockers: ['MISSING_OR_UNKNOWN_PATH'] },
        })
        expect(result.failure?.canForceDelete).toBeFalsy()
        expect(config.snapshot().worktreeRecords).toContainEqual(record)
        expect(await git(repo, 'branch', '--list', 'feature/中文')).toContain('feature/中文')
      },
      15000,
    )
    it('keeps registry and diagnostic states on read failures, external entries and Host identity conflicts', async () => {
      const { record, workspace } = await manager.createWorktree(input(repo))
      const external = join(root, 'external')
      await git(repo, 'worktree', 'add', '--detach', external)
      expect((await manager.scanWorktrees(repo)).external).toMatchObject([
        { path: external, branch: null },
      ])
      const session: TerminalSession = {
        id: randomUUID(),
        projectPath: repo,
        workspaceId: workspace.id,
        cwd: repo,
        workspaceKind: 'git-worktree',
        worktreeId: record.id,
        repoCommonDir: record.repoCommonDir,
        cols: 80,
        rows: 24,
        exited: false,
      }
      expect((await manager.scanWorktrees(repo, [session])).entries[0].status).toBe('conflict')
      expect(
        (
          await manager.scanWorktrees(repo, [
            { ...session, cwd: record.path, projectPath: '/another/project' },
          ])
        ).entries[0].status,
      ).toBe('conflict')
      const isolated = new GitService()
      vi.spyOn(isolated, 'listWorktrees').mockRejectedValue(new Error('temporary unavailable'))
      const scan = await new WorktreeManager(
        config,
        join(root, '.cota-dev', 'worktrees'),
        isolated,
      ).scanWorktrees(repo)
      expect(scan.entries[0]).toMatchObject({
        record,
        status: 'unavailable',
        error: 'temporary unavailable',
      })
      const moved = join(root, 'moved-worktree')
      const sessions = [{ ...session, cwd: record.path }]
      await rename(record.path, moved)
      expect((await manager.scanWorktrees(repo, sessions)).entries[0].status).toBe('missing')
      expect(config.snapshot().worktreeRecords).toEqual([record])
      const target = { projectPath: repo, workspaceId: workspace.id }
      await expect(manager.withTerminalTarget(target, (binding) => binding.cwd)).rejects.toThrow()
      await rename(moved, record.path)
      expect((await manager.scanWorktrees(repo, sessions)).entries[0].status).toBe('ready')
      expect(await manager.withTerminalTarget(target, (binding) => binding.cwd)).toBe(record.path)
    }, 15000)
  })

  describe('repository discovery and authoritative listing', () => {
    it('distinguishes non-Git, missing directory, corrupt and bare repositories', async () => {
      expect(await service.inspectRepository(root)).toMatchObject({
        status: 'nonGit',
        code: 'NOT_GIT_REPO',
      })
      expect(await service.inspectRepository(join(root, 'missing'))).toMatchObject({
        status: 'unavailable',
        code: 'REPOSITORY_UNAVAILABLE',
      })
      const broken = join(root, 'broken')
      await mkdir(broken)
      await writeFile(join(broken, '.git'), 'gitdir: /missing/cota-gitdir\n')
      expect(await service.inspectRepository(broken)).toMatchObject({ status: 'unavailable' })
      const bare = join(root, 'bare.git')
      await git(root, 'init', '--bare', bare)
      expect(await service.inspectRepository(bare)).toMatchObject({
        status: 'unsupported',
        isBare: true,
        code: 'UNSUPPORTED_REPOSITORY',
      })
    })
    it('lists two external worktrees including real branch switches, detached, locked and prunable states', async () => {
      const one = join(root, 'external one')
      const two = join(root, 'external 二')
      await git(repo, 'worktree', 'add', '-b', 'feature/one', one)
      await git(repo, 'worktree', 'add', '-b', 'feature/two', two)
      await git(one, 'checkout', '--detach')
      await git(repo, 'worktree', 'lock', '--reason', 'please keep', one)
      await rm(two, { recursive: true })
      const entries = await manager.listWorktrees(repo)
      expect(entries).toHaveLength(3)
      expect(entries[0]).toMatchObject({ path: repo, isMain: true, branch: 'main' })
      expect(entries[1]).toMatchObject({
        path: one,
        branch: null,
        locked: true,
        lockReason: 'please keep',
      })
      expect(entries[2]).toMatchObject({ path: two, branch: 'feature/two', prunable: true })
      expect(entries.every((entry) => !entry.managedByCota)).toBe(true)
    })
    it('clears inherited Git context, config injection, index and namespace overrides', async () => {
      for (const key of [
        'GIT_DIR',
        'GIT_COMMON_DIR',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
        'GIT_NAMESPACE',
      ])
        vi.stubEnv(key, '/missing/wrong')
      vi.stubEnv('GIT_CONFIG_COUNT', '1')
      vi.stubEnv('GIT_CONFIG_KEY_0', 'core.bare')
      vi.stubEnv('GIT_CONFIG_VALUE_0', 'true')
      expect(gitEnvironment()).not.toHaveProperty('GIT_CONFIG_COUNT')
      expect((await service.requireRepository(repo)).rootPath).toBe(repo)
      expect(await service.listWorktrees(repo)).toHaveLength(1)
    })
  })

  describe('controlled worktree creation and persistence', () => {
    it('creates from a local commit OID, persists provenance, and reads current branches from Git', async () => {
      const { record, worktree } = await manager.createWorktree(input(repo))
      expect(record).toMatchObject({
        projectPath: repo,
        repoCommonDir: join(repo, '.git'),
        origin: 'created',
        initialBranch: 'feature/中文',
        baseRef: 'main',
      })
      expect(record.path).toBe(join(root, '.cota-dev', 'worktrees', '项目-空格', '功能-工作区'))
      expect(worktree).toMatchObject({
        path: record.path,
        branch: 'feature/中文',
        managedByCota: true,
        worktreeId: record.id,
      })
      expect(await readFile(join(record.path, 'example.txt'), 'utf8')).toBe('initial\n')
      await git(record.path, 'switch', '-c', 'changed')
      expect(
        (await manager.listWorktrees(repo)).find((entry) => entry.path === record.path),
      ).toMatchObject({ branch: 'changed', managedByCota: true })
      expect(config.snapshot().worktreeRecords[0].initialBranch).toBe('feature/中文')
      const restored = await new ConfigStore(
        join(root, 'config.json'),
        join(root, 'workspace.json'),
      ).load()
      expect(restored.warning).toBeUndefined()
      expect(restored.config.worktreeRecords).toEqual([record])
      expect(restored.config.layout?.workspaces).toEqual([
        expect.objectContaining({ kind: 'local', projectPath: repo }),
        expect.objectContaining({ kind: 'git-worktree', worktreeId: record.id }),
      ])
    })
    it('keeps registry records when a project is explicitly forgotten', async () => {
      const { record } = await manager.createWorktree(input(repo))
      await config.removeProject(repo)
      expect(config.snapshot().projects).not.toContain(repo)
      expect(config.snapshot().worktreeRecords).toEqual([record])
      await config.addProject(repo)
      expect(
        (await manager.listWorktrees(repo)).find((entry) => entry.path === record.path)
          ?.managedByCota,
      ).toBe(true)
    })
    it.each(['--help', 'has spaces', '@{-1}'])(
      'rejects unsafe or invalid branch names without changing Git: %s',
      async (name) => {
        await expect(manager.createWorktree(input(repo, name))).rejects.toMatchObject({
          code: 'INVALID_BRANCH_NAME',
        })
        expect(await service.listWorktrees(repo)).toHaveLength(1)
        expect(config.snapshot().worktreeRecords).toEqual([])
      },
    )
    it('rejects duplicate branches without overwriting data', async () => {
      await expect(manager.createWorktree(input(repo, 'main'))).rejects.toMatchObject({
        code: 'BRANCH_EXISTS',
      })
      expect(await service.listWorktrees(repo)).toHaveLength(1)
    })
    it.each(['missing-commit', '--help', 'does-not-exist^{tree}'])(
      'rejects invalid base reference %s without overwriting data',
      async (baseRef) => {
        await expect(manager.createWorktree({ ...input(repo), baseRef })).rejects.toMatchObject({
          code: 'BASE_REF_NOT_FOUND',
        })
        expect(await service.listWorktrees(repo)).toHaveLength(1)
        expect(config.snapshot().worktreeRecords).toEqual([])
      },
    )
    it('rejects unborn HEAD without overwriting data', async () => {
      const unborn = join(root, 'unborn')
      await init(unborn, false)
      await config.addProject(unborn)
      await expect(
        manager.createWorktree({ ...input(unborn), baseRef: 'HEAD' }),
      ).rejects.toMatchObject({ code: 'BASE_REF_NOT_FOUND' })
      expect(await service.listWorktrees(repo)).toHaveLength(1)
    })
    it('rejects unknown projects and malformed requests before creating directories', async () => {
      for (const value of [
        null,
        { ...input(repo), name: '  ' },
        { ...input(repo), baseRef: 'main\0' },
        { ...input(repo), projectPath: root },
      ])
        await expect(manager.createWorktree(value)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(manager.suggestName(root)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(lstat(join(root, 'worktrees'))).rejects.toMatchObject({ code: 'ENOENT' })
    })
    it('does not overwrite an existing target directory or accept a symlinked repository parent', async () => {
      const target = join(root, 'existing')
      await mkdir(target)
      await writeFile(join(target, 'keep.txt'), 'keep')
      await expect(
        service.addWorktree(repo, target, 'new', (await git(repo, 'rev-parse', 'HEAD')).trim()),
      ).rejects.toMatchObject({ code: 'PATH_CONFLICT' })
      expect(await readFile(join(target, 'keep.txt'), 'utf8')).toBe('keep')
      const { record } = await manager.createWorktree(input(repo))
      const otherRoot = join(root, 'unsafe')
      await mkdir(otherRoot)
      await linkDirectory(target, join(otherRoot, basename(dirname(record.path))))
      const unsafe = new WorktreeManager(config, otherRoot)
      await expect(unsafe.createWorktree(input(repo, 'another'))).rejects.toMatchObject({
        code: 'PATH_CONFLICT',
      })
      expect(await readFile(join(target, 'keep.txt'), 'utf8')).toBe('keep')
    })
    it('reports recoverable partial success if config persistence fails and never removes the worktree', async () => {
      vi.spyOn(config, 'reserveWorktreeName').mockRejectedValueOnce(new Error('disk full'))
      await expect(manager.createWorktree(input(repo))).rejects.toThrow('disk full')
      expect(await service.listWorktrees(repo)).toHaveLength(1)
      expect(await git(repo, 'branch', '--list', 'feature/中文')).toBe('')
      vi.spyOn(config, 'registerWorktree').mockRejectedValueOnce(new Error('disk full'))
      const failure = await manager
        .createWorktree(input(repo))
        .catch((error: WorktreeError) => error)
      expect(failure).toMatchObject({
        code: 'CONFIG_PERSIST_FAILED',
        details: { gitState: 'created', operationId: expect.any(String), path: expect.any(String) },
      })
      const path = (failure as WorktreeError).details!.path!
      const history = (
        await new ConfigStore(join(root, 'config.json'), join(root, 'workspace.json')).load()
      ).config.worktreeNameHistory
      expect(Object.values(history!).flat()).toContain(basename(path).toLowerCase())
      expect(await readFile(join(path, 'example.txt'), 'utf8')).toBe('initial\n')
      expect(await service.listWorktrees(repo)).toHaveLength(2)
      expect(config.snapshot().worktreeRecords).toEqual([])
      expect(
        (await manager.listWorktrees(repo)).find((entry) => entry.path === path)?.managedByCota,
      ).toBe(false)
    })
    it('rechecks Git after a failed or timed-out write and does not infer rollback from the command error', async () => {
      const isolated = new GitService()
      const add = isolated.addWorktree.bind(isolated)
      vi.spyOn(isolated, 'addWorktree').mockImplementationOnce(async (...args) => {
        await add(...args)
        throw new WorktreeError('GIT_COMMAND_FAILED', 'simulated timeout after checkout')
      })
      const subject = new WorktreeManager(config, join(root, 'partial'), isolated)
      await expect(subject.createWorktree(input(repo))).rejects.toMatchObject({
        code: 'GIT_COMMAND_FAILED',
        details: { gitState: 'created', worktrees: expect.any(Array) },
      })
      expect(await service.listWorktrees(repo)).toHaveLength(2)
      expect(config.snapshot().worktreeRecords).toEqual([])
    })
    it('returns an unknown state when post-write Git inspection fails, preserving files and records', async () => {
      const isolated = new GitService()
      const add = isolated.addWorktree.bind(isolated)
      vi.spyOn(isolated, 'addWorktree').mockImplementationOnce(async (...args) => {
        await add(...args)
        vi.spyOn(isolated, 'listWorktrees').mockRejectedValue(
          new WorktreeError('GIT_COMMAND_FAILED', 'temporary read failure'),
        )
      })
      const subject = new WorktreeManager(config, join(root, 'unknown'), isolated)
      await expect(subject.createWorktree(input(repo))).rejects.toMatchObject({
        details: { gitState: 'unknown', path: expect.any(String) },
      })
      expect(await service.listWorktrees(repo)).toHaveLength(2)
      expect(config.snapshot().worktreeRecords).toEqual([])
    })
    it('serializes duplicate same-repository creation and releases the gate after failure', async () => {
      const results = await Promise.allSettled([
        manager.createWorktree(input(repo)),
        manager.createWorktree(input(repo)),
      ])
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'BRANCH_EXISTS' },
      })
      expect(config.snapshot().worktreeRecords).toHaveLength(1)
      await expect(manager.withRepositoryLock(join(repo, '.git'), () => 'released')).resolves.toBe(
        'released',
      )
    })
    describe('concurrent creation after an existing worktree', () => {
      let firstPath: string
      beforeEach(async () => {
        firstPath = (await manager.createWorktree(input(repo))).record.path
        await expect(manager.createWorktree(input(repo))).rejects.toMatchObject({
          code: 'BRANCH_EXISTS',
        })
      })
      it('allocates distinct paths to concurrent branches after a failed creation', async () => {
        const [second, third] = await Promise.all([
          manager.createWorktree(input(repo, 'second')),
          manager.createWorktree(input(repo, 'third')),
        ])
        expect([second.record.path, third.record.path].sort()).toEqual(
          [`${firstPath}-2`, `${firstPath}-3`].sort(),
        )
        expect(await service.listWorktrees(repo)).toHaveLength(4)
      })
    })
    it('serializes aliases of the same repository while allowing independent repositories to proceed', async () => {
      const other = join(root, 'second repo')
      await init(other)
      await config.addProject(other)
      const linked = join(root, 'same-repo')
      await git(repo, 'worktree', 'add', '-b', 'same-repo', linked)
      await config.addProject(linked)
      let release!: () => void
      let started!: () => void
      const entered = new Promise<void>((resolve) => {
        started = resolve
      })
      const held = manager.withRepositoryLock(
        join(repo, '.git'),
        () =>
          new Promise<void>((resolve) => {
            release = resolve
            started()
          }),
      )
      await entered
      let completed = false
      const waiting = manager.createWorktree(input(linked)).then(() => {
        completed = true
      })
      await manager.createWorktree(input(other, 'independent'))
      expect(completed).toBe(false)
      release()
      await Promise.all([held, waiting])
      expect(completed).toBe(true)
    })
    it('uses the main repository name for aliases and isolates same-named repositories with a short ID', async () => {
      const { record } = await manager.createWorktree(input(repo))
      const other = join(root, 'other', basename(repo))
      await init(other)
      await config.addProject(other)
      const otherCreated = await manager.createWorktree(input(other))
      expect(dirname(otherCreated.record.path)).toBe(
        `${dirname(record.path)}-${otherCreated.record.repoId.slice(0, 8)}`,
      )
      await config.addProject(record.path)
      const aliasCreated = await manager.createWorktree(input(record.path, 'alias'))
      expect(aliasCreated.record.path).toBe(`${record.path}-2`)
      expect(aliasCreated.record.repoId).toBe(record.repoId)
      const restored = new ConfigStore(join(root, 'config.json'), join(root, 'workspace.json'))
      await restored.load()
      const restarted = new WorktreeManager(restored, join(root, '.cota-dev', 'worktrees'))
      const next = await restarted.createWorktree(input(other, 'next'))
      expect(next.record.path).toBe(`${otherCreated.record.path}-2`)
      expect((await restarted.inspectRemoval(next.record.id, [])).allowed).toBe(true)
    }, 15000)
    it('does not claim unowned directories or trust a missing or replaced repository ownership marker', async () => {
      const parent = join(root, '.cota-dev', 'worktrees', '项目-空格')
      await mkdir(parent, { recursive: true })
      await writeFile(join(parent, 'keep.txt'), 'keep')
      const { record } = await manager.createWorktree(input(repo))
      expect(dirname(record.path)).toBe(`${parent}-${record.repoId.slice(0, 8)}`)
      expect(await readFile(join(parent, 'keep.txt'), 'utf8')).toBe('keep')
      const marker = join(dirname(record.path), '.cota-repository')
      await rm(marker)
      expect((await manager.inspectRemoval(record.id, [])).blockers).toContain('OWNERSHIP_MISMATCH')
      const outside = join(root, 'marker')
      await writeFile(outside, record.repoId)
      if (isWindows) await linkDirectory(root, marker)
      else await symlink(outside, marker)
      expect((await manager.inspectRemoval(record.id, [])).blockers).toContain('OWNERSHIP_MISMATCH')
      await expect(manager.createWorktree(input(repo, 'second'))).rejects.toMatchObject({
        code: 'PATH_CONFLICT',
      })
      expect(await readFile(join(record.path, 'example.txt'), 'utf8')).toBe('initial\n')
    })
    it('isolates .cota-dev/.cota roots and never treats the other environment as managed', async () => {
      const releaseConfig = new ConfigStore(
        join(root, 'release-config.json'),
        join(root, 'release-workspace.json'),
      )
      await releaseConfig.load()
      await releaseConfig.addProject(repo)
      const release = new WorktreeManager(releaseConfig, join(root, '.cota', 'worktrees'))
      const devCreated = await manager.createWorktree(input(repo, 'dev-branch'))
      const released = await release.createWorktree(input(repo, 'release-branch'))
      expect(devCreated.record.path).toBe(
        join(root, '.cota-dev', 'worktrees', '项目-空格', '功能-工作区'),
      )
      expect(released.record.path).toBe(
        join(root, '.cota', 'worktrees', '项目-空格', '功能-工作区'),
      )
      expect(devCreated.record.repoId).toBe(released.record.repoId)
      expect(
        (await manager.listWorktrees(repo)).find((entry) => entry.path === released.record.path)
          ?.managedByCota,
      ).toBe(false)
      expect(
        (await release.listWorktrees(repo)).find((entry) => entry.path === devCreated.record.path)
          ?.managedByCota,
      ).toBe(false)
    })
    it('does not grant deletion provenance based on directory names or main-worktree records', async () => {
      const external = join(root, '.cota-dev', 'worktrees', 'looks-managed')
      await git(repo, 'worktree', 'add', '-b', 'external', external)
      const common = join(repo, '.git')
      const record: WorktreeRecord = {
        id: randomUUID(),
        repoId: 'a'.repeat(24),
        projectPath: repo,
        repoCommonDir: common,
        path: external,
        origin: 'linked',
        registeredAt: new Date().toISOString(),
      }
      await config.registerWorktree(record)
      await config.registerWorktree({ ...record, id: randomUUID(), path: repo, origin: 'created' })
      expect((await manager.listWorktrees(repo)).every((entry) => !entry.managedByCota)).toBe(true)
    })
    it('does not start Git writes if a preserved invalid config prevents saving', async () => {
      const file = join(root, 'invalid.json')
      await writeFile(file, JSON.stringify({ projects: null }))
      const blocked = new ConfigStore(file, join(root, 'workspace.json'))
      expect((await blocked.load()).warning).toContain('projects 项目列表无效')
      expect(blocked.snapshot()).toEqual(DEFAULT_CONFIG)
      await expect(blocked.addProject(repo)).rejects.toThrow('原文件已保留')
      expect(await service.listWorktrees(repo)).toHaveLength(1)
    })
  })
})
