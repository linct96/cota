import { event, extra, mocks, path, remove, target } from './ipc.fixture'
import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

describe('Workspace and project removal IPC', () => {
  beforeEach(() => {
    mocks.config.projects = [path]
  })

  it('keeps Host sessions outside the project list without adding their projects', async () => {
    mocks.config.projects = []
    const session = {
      id: target.workspaceId,
      workspaceId: target.workspaceId,
      projectPath: path,
      cols: 80,
      rows: 24,
      exited: false,
    }
    const latest = { ...session, exited: true, exitCode: 7 }
    mocks.list
      .mockResolvedValueOnce([session, { ...session, id: extra.workspaceId }])
      .mockResolvedValueOnce([latest, { ...session, id: extra.workspaceId }])
    const result = await mocks.handlers.get('app:bootstrap')!(event)
    expect(result).toEqual({
      ok: true,
      value: {
        config: { ...mocks.config, projects: [] },
        sessions: [latest, { ...session, id: extra.workspaceId }],
        warning: undefined,
        worktreeScans: {},
      },
    })
    expect(mocks.addProject).not.toHaveBeenCalled()
    expect(mocks.scanWorktrees).not.toHaveBeenCalled()
    expect(mocks.setScrollback).toHaveBeenCalledExactlyOnceWith(5000)
  })

  it('closes all project workspaces before forgetting the project', async () => {
    expect(await mocks.handlers.get('project:remove')!(event, path)).toEqual({
      ok: true,
      value: true,
    })
    expect(mocks.closeProject).toHaveBeenCalledExactlyOnceWith(path)
    expect(mocks.closeProject.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.removeProject.mock.invocationCallOrder[0],
    )
    expect(mocks.removeProject).toHaveBeenCalledExactlyOnceWith(path)
    expect(mocks.closeWorkspace).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('blocks project and workspace deletion and terminal creation until project cleanup finishes', async () => {
    let finish!: () => void
    mocks.closeProject.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    const pending = mocks.handlers.get('project:remove')!(event, path)
    expect(await remove()).toEqual({ ok: true, value: false })
    expect(await mocks.handlers.get('project:remove')!(event, path)).toEqual({
      ok: true,
      value: false,
    })
    expect(await mocks.handlers.get('terminal:create')!(event, extra)).toMatchObject({ ok: false })
    expect(mocks.removeProject).not.toHaveBeenCalled()
    finish()
    expect(await pending).toEqual({ ok: true, value: true })
  })

  it('retains project records when project cleanup fails and allows retry', async () => {
    mocks.closeProject.mockRejectedValueOnce(new Error('permission denied'))
    expect(await mocks.handlers.get('project:remove')!(event, path)).toMatchObject({
      ok: false,
      error: expect.stringContaining('项目仍保留'),
    })
    expect(mocks.removeProject).not.toHaveBeenCalled()
    expect(await mocks.handlers.get('project:remove')!(event, path)).toEqual({
      ok: true,
      value: true,
    })
  })

  it.each(['../relative', null])(
    'validates project deletion paths before cleanup: %j',
    async (value) => {
      expect(await mocks.handlers.get('project:remove')!(event, value)).toMatchObject({ ok: false })
      expect(mocks.closeProject).not.toHaveBeenCalled()
      expect(mocks.removeProject).not.toHaveBeenCalled()
    },
  )

  it('closes only the requested workspace without forgetting its project', async () => {
    expect(await remove()).toEqual({ ok: true, value: true })
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.closeWorkspace).toHaveBeenCalledExactlyOnceWith({
      projectPath: target.projectPath,
      workspaceId: target.workspaceId,
    })
    expect(mocks.removeProject).not.toHaveBeenCalled()
    expect(mocks.closeProject).not.toHaveBeenCalled()
  })

  it('does not close a workspace through a replacement connection', async () => {
    let finish!: () => void
    mocks.flush.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    const pending = remove()
    mocks.hostGeneration++
    finish()
    expect(await pending).toMatchObject({ ok: false, error: expect.stringContaining('连接已变化') })
    expect(mocks.closeWorkspace).not.toHaveBeenCalled()
    expect(await remove()).toEqual({ ok: true, value: true })
  })

  it('rejects removal of the last base workspace before ending terminals', async () => {
    mocks.assertBaseWorkspaceRemovable.mockImplementationOnce(() => {
      throw new Error('每个项目至少保留一个基础工作区。')
    })
    expect(await remove()).toMatchObject({
      ok: false,
      error: expect.stringContaining('至少保留一个基础工作区'),
    })
    expect(mocks.closeWorkspace).not.toHaveBeenCalled()
    expect(mocks.removeProject).not.toHaveBeenCalled()
  })

  it('returns a project persistence failure and allows retry', async () => {
    const removeProject = () => mocks.handlers.get('project:remove')!(event, path)
    mocks.removeProject.mockRejectedValueOnce(new Error('disk full'))
    expect(await removeProject()).toEqual({
      ok: false,
      error: expect.stringContaining('项目仍保留'),
    })
    expect(await removeProject()).toEqual({ ok: true, value: true })
  })

  it('retains the workspace when process cleanup fails and allows retry', async () => {
    mocks.closeWorkspace.mockRejectedValueOnce(new Error('permission denied'))
    expect(await remove()).toEqual({ ok: false, error: expect.stringContaining('工作区仍保留') })
    expect(mocks.removeProject).not.toHaveBeenCalled()
    expect(await remove()).toEqual({ ok: true, value: true })
  })

  it('blocks duplicate deletion and creates in that workspace, but permits sibling workspaces', async () => {
    let finish!: () => void
    mocks.closeWorkspace.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    const pending = remove()
    expect(await remove()).toEqual({ ok: true, value: false })
    const create = mocks.handlers.get('terminal:create')!
    expect(await create(event, target)).toEqual({
      ok: false,
      error: expect.stringContaining('正在删除'),
    })
    expect(mocks.create).not.toHaveBeenCalled()
    mocks.gitStatus.mockResolvedValueOnce({ files: [] })
    expect(await mocks.handlers.get('git:status')!(event, extra)).toEqual({
      ok: true,
      value: { files: [] },
    })
    expect(await mocks.handlers.get('git:mutate')!(event, extra)).toMatchObject({
      ok: false,
      error: expect.stringContaining('正在关闭'),
    })
    expect(await create(event, extra)).toMatchObject({ ok: true })
    expect(mocks.create).toHaveBeenCalledOnce()
    finish()
    expect(await pending).toEqual({ ok: true, value: true })
  })

  it.each([
    null,
    { projectPath: '../relative', workspaceId: path },
    { projectPath: path },
    { projectPath: path, workspaceId: '../other' },
  ])('rejects malformed targets before ending terminals: %j', async (value) => {
    expect(await remove(value)).toMatchObject({ ok: false })
    expect(mocks.closeWorkspace).not.toHaveBeenCalled()
    expect(mocks.removeProject).not.toHaveBeenCalled()
  })

  it('does not add projects when switching to an unmanaged path', async () => {
    const select = mocks.handlers.get('project:select')!
    const project = await realpath(process.cwd())
    mocks.config.projects = [project]
    expect(await select(event, project)).toMatchObject({ ok: true })
    expect(await select(event, '/unmanaged')).toMatchObject({ ok: false })
    expect(mocks.addProject).not.toHaveBeenCalled()
  })

  it('returns the persisted base workspace from the explicit add action', async () => {
    const project = await realpath(process.cwd())
    const workspace = {
      id: target.workspaceId,
      projectPath: project,
      kind: 'local',
      name: '工作区',
    }
    mocks.chooseFile.mockResolvedValueOnce({ canceled: false, filePaths: [project] })
    mocks.addProject.mockResolvedValueOnce(workspace)
    expect(await mocks.handlers.get('project:open')!(event)).toEqual({ ok: true, value: workspace })
    expect(mocks.addProject).toHaveBeenCalledExactlyOnceWith(project)
  })

  it('reopens the existing worktree only after validating its binding', async () => {
    const cwd = await realpath(process.cwd())
    const record = {
      id: extra.workspaceId,
      projectPath: dirname(cwd),
      path: cwd,
      repoCommonDir: join(dirname(cwd), '.git'),
      repoId: 'a'.repeat(24),
      origin: 'created' as const,
      registeredAt: new Date().toISOString(),
    }
    const workspace = {
      id: target.workspaceId,
      projectPath: record.projectPath,
      kind: 'git-worktree' as const,
      worktreeId: record.id,
      name: 'Existing worktree',
    }
    mocks.config.projects = [record.projectPath]
    mocks.config.worktreeRecords = [record]
    mocks.config.layout = {
      workspaces: [workspace],
      tabs: [],
      selectedWorkspaces: {},
      activeTabs: {},
    }
    mocks.chooseFile.mockResolvedValueOnce({ canceled: false, filePaths: [cwd] })
    mocks.withTerminalTarget.mockImplementationOnce((workspaceTarget, action) =>
      Promise.resolve(
        action({ ...workspaceTarget, cwd, workspaceKind: 'git-worktree', worktreeId: record.id }),
      ),
    )
    const open = mocks.handlers.get('project:open')!
    expect(await open(event)).toEqual({ ok: true, value: workspace })
    expect(mocks.withTerminalTarget).toHaveBeenCalledExactlyOnceWith(
      { projectPath: workspace.projectPath, workspaceId: workspace.id },
      expect.any(Function),
    )

    mocks.chooseFile.mockResolvedValueOnce({ canceled: false, filePaths: [cwd] })
    mocks.withTerminalTarget.mockRejectedValueOnce(new Error('工作树身份已改变'))
    expect(await open(event)).toEqual({ ok: false, error: '工作树身份已改变' })

    mocks.config.projects = []
    delete mocks.config.layout
    mocks.chooseFile.mockResolvedValueOnce({ canceled: false, filePaths: [cwd] })
    expect(await open(event)).toMatchObject({
      ok: false,
      error: expect.stringContaining('没有可切换的工作区'),
    })
    expect(mocks.addProject).not.toHaveBeenCalled()
  })

  it('does not add the new target of a replaced worktree path as a project', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'cota-open-worktree-')))
    try {
      const registered = join(dir, 'registered')
      await symlink(process.cwd(), registered, process.platform === 'win32' ? 'junction' : 'dir')
      mocks.config.worktreeRecords = [
        {
          id: extra.workspaceId,
          projectPath: path,
          path: registered,
          repoCommonDir: join(path, '.git'),
          repoId: 'a'.repeat(24),
          origin: 'created',
          registeredAt: new Date().toISOString(),
        },
      ]
      mocks.chooseFile.mockResolvedValueOnce({ canceled: false, filePaths: [registered] })

      expect(await mocks.handlers.get('project:open')!(event)).toMatchObject({
        ok: false,
        error: expect.stringContaining('工作树目录指向已改变'),
      })
      expect(mocks.addProject).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects untrusted senders before ending terminals', async () => {
    expect(await mocks.handlers.get('workspace:remove')!({ ...event, sender: {} }, target)).toEqual(
      {
        ok: false,
        error: '拒绝未授权的窗口请求。',
      },
    )
    expect(mocks.closeWorkspace).not.toHaveBeenCalled()
  })
})
