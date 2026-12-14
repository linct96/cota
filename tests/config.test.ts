import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { ConfigStore } from '../src/main/settings/config-store'
import { DEFAULT_CONFIG } from '../src/shared/contracts'
import type { NotificationSound } from '../src/shared/notification-sounds'
import { readNotificationSound } from '../src/main/settings/notification-sound'
import { preferences } from '../src/main/validation'
import { preferredWorkspaceOpener } from '../src/shared/open-with'

let root: string
let file: string
let workspaceFile: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cota-config-'))
  file = join(root, 'config.json')
  workspaceFile = join(root, 'state', 'workspace.json')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function invalidValues(values: unknown[]) {
  return values.map((value) => ({ value, label: JSON.stringify(value) }))
}

describe('local JSON configuration', () => {
  it('defaults missing quota refresh settings and validates interval settings', async () => {
    await writeFile(file, JSON.stringify({ projects: [], settings: {} }))
    const store = new ConfigStore(file, workspaceFile)
    const loaded = await store.load()
    expect(loaded.warning).toBeUndefined()
    expect(loaded.config.preferences.usageRefresh).toEqual({
      enabled: true,
      activeIntervalMinutes: 5,
      inactiveIntervalMinutes: 30,
    })
    const usageRefresh = { enabled: false, activeIntervalMinutes: 2, inactiveIntervalMinutes: 30 }
    await store.savePreferences({ ...loaded.config.preferences, usageRefresh })
    expect(JSON.parse(await readFile(file, 'utf8')).settings).toEqual({
      agents: { usageRefresh: { enabled: false, activeIntervalMinutes: 2 } },
    })
    expect(
      (await new ConfigStore(file, workspaceFile).load()).config.preferences.usageRefresh,
    ).toEqual(usageRefresh)
    for (const invalid of [
      { ...usageRefresh, enabled: 'false' },
      { ...usageRefresh, activeIntervalMinutes: 3 },
      { ...usageRefresh, inactiveIntervalMinutes: 1 },
    ])
      expect(() => preferences({ ...loaded.config.preferences, usageRefresh: invalid })).toThrow()
  })

  it('starts with default configuration', async () => {
    const store = new ConfigStore(file, workspaceFile)
    expect((await store.load()).config).toEqual(DEFAULT_CONFIG)
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(DEFAULT_CONFIG.preferences.fileExplorer.followSymlinks).toBe(true)
    expect(DEFAULT_CONFIG.preferences.fileIconTheme).toBe('default')
  })

  it('keeps explicit defaults on disk until the corresponding setting is changed and reset', async () => {
    const explicit = {
      notifications: { enabled: true },
      terminal: { appearance: { fontSize: 14 } },
    }
    const original = JSON.stringify({ projects: [], settings: explicit })
    await writeFile(file, original)
    const store = new ConfigStore(file, workspaceFile)
    expect(await store.load()).toEqual({ config: DEFAULT_CONFIG, warning: undefined })
    expect(await readFile(file, 'utf8')).toBe(original)
    await store.addProject('/tmp/project')
    expect(JSON.parse(await readFile(file, 'utf8')).settings).toEqual(explicit)

    const terminalAppearance = { ...DEFAULT_CONFIG.preferences.terminalAppearance, fontWeight: 500 }
    await store.savePreferences({ ...store.snapshot().preferences, terminalAppearance })
    expect(JSON.parse(await readFile(file, 'utf8')).settings).toEqual({
      notifications: { enabled: true },
      terminal: { appearance: { fontSize: 14, fontWeight: 500 } },
    })
    expect(
      (await new ConfigStore(file, workspaceFile).load()).config.preferences.terminalAppearance,
    ).toEqual(terminalAppearance)

    await store.savePreferences({ ...store.snapshot().preferences, notificationsEnabled: false })
    await store.savePreferences(DEFAULT_CONFIG.preferences)
    expect(JSON.parse(await readFile(file, 'utf8')).settings).toEqual({
      terminal: { appearance: { fontSize: 14 } },
    })
  })

  it.each([false, true])(
    'drops obsolete terminal window blur %s on save, not on load',
    async (windowBlur) => {
      const terminalAppearance = {
        ...DEFAULT_CONFIG.preferences.terminalAppearance,
        backgroundOpacity: 0.5,
      }
      const original = JSON.stringify({
        projects: [],
        settings: { terminal: { appearance: { ...terminalAppearance, windowBlur } } },
      })
      await writeFile(file, original)
      const store = new ConfigStore(file, workspaceFile)
      const loaded = await store.load()
      expect(loaded.warning).toBeUndefined()
      expect(loaded.config.preferences.terminalAppearance).toEqual(terminalAppearance)
      expect(await readFile(file, 'utf8')).toBe(original)
      await store.savePreferences(loaded.config.preferences)
      expect(JSON.parse(await readFile(file, 'utf8')).settings.terminal.appearance).toEqual(
        terminalAppearance,
      )
    },
  )

  it.each([
    [false, 'Dracula'],
    [true, 'GitHub Light'],
  ])('keeps terminal themes without legacy overrides (switch %s)', async (flag, themeLight) => {
    const terminalAppearance = {
      ...DEFAULT_CONFIG.preferences.terminalAppearance,
      themeDark: 'Dracula',
      themeLight: 'GitHub Light',
    }
    await writeFile(
      file,
      JSON.stringify({
        projects: [],
        settings: {
          terminal: {
            appearance: {
              ...terminalAppearance,
              separateLightTheme: flag,
              colors: { background: '#123456', red: '#ff5555' },
            },
          },
        },
      }),
    )

    const store = new ConfigStore(file, workspaceFile)
    const loaded = await store.load()
    expect(loaded.warning).toBeUndefined()
    expect(loaded.config.preferences.terminalAppearance).toEqual({
      ...terminalAppearance,
      themeLight,
    })
    await store.savePreferences(loaded.config.preferences)
    expect((await new ConfigStore(file, workspaceFile).load()).config).toEqual(loaded.config)
    expect(JSON.parse(await readFile(file, 'utf8')).settings.terminal.appearance).toEqual(
      loaded.config.preferences.terminalAppearance,
    )
  })

  it('defaults the file icon theme and explorer symlink setting', () => {
    expect(
      preferences({ ...DEFAULT_CONFIG.preferences, fileIconTheme: undefined }).fileIconTheme,
    ).toBe('default')
    expect(
      preferences({ ...DEFAULT_CONFIG.preferences, fileExplorer: undefined }).fileExplorer
        .followSymlinks,
    ).toBe(true)
    expect(
      preferences({
        ...DEFAULT_CONFIG.preferences,
        fileExplorer: { showIgnored: true, followSymlinks: false },
      }).fileExplorer.followSymlinks,
    ).toBe(false)
  })

  it.each(invalidValues([null, false, 1, 'invalid', {}, []]))(
    'rejects invalid file icon theme: $label',
    ({ value }) => {
      expect(() => preferences({ ...DEFAULT_CONFIG.preferences, fileIconTheme: value })).toThrow(
        '文件图标主题选项无效',
      )
    },
  )

  it('persists a managed project with its base workspace and saves shell preferences', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    const workspace = await store.addProject('/tmp/中文 项目')
    await store.savePreferences({
      ...DEFAULT_CONFIG.preferences,
      shellName: '我的 Bash',
      shellPath: '/bin/bash',
      scrollback: 1000,
      preventSleep: true,
    })
    const restored = await new ConfigStore(file, workspaceFile).load()
    expect(restored.config).toMatchObject({
      worktreeRecords: [],
      projects: ['/tmp/中文 项目'],
      layout: { workspaces: [workspace] },
      preferences: {
        ...DEFAULT_CONFIG.preferences,
        shellName: '我的 Bash',
        shellPath: '/bin/bash',
        scrollback: 1000,
        preventSleep: true,
      },
    })
    const quickCommands = [
      {
        id: 'dev',
        name: '开发服务',
        command: 'pnpm dev\npnpm build',
        scope: { type: 'project' as const, projectPath: '/tmp/中文 项目' },
      },
      { id: 'status', name: '状态', command: 'git status', scope: { type: 'global' as const } },
    ]
    await store.savePreferences({ ...store.snapshot().preferences, quickCommands })
    expect(
      (await new ConfigStore(file, workspaceFile).load()).config.preferences.quickCommands,
    ).toEqual(quickCommands)
    const saved = {
      projects: ['/tmp/中文 项目'],
      settings: {
        terminal: { shellName: '我的 Bash', shellPath: '/bin/bash', scrollback: 1000 },
        quickCommands,
      },
    }
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(saved)
    expect((await stat(file)).mode & 0o777).toBe(0o600)

    await writeFile(
      file,
      JSON.stringify({
        ...saved,
        settings: {
          ...saved.settings,
          quickCommands: [
            { ...quickCommands[0], mode: 'service', port: 'auto' },
            { ...quickCommands[1], mode: 'task' },
          ],
        },
      }),
    )
    const upgraded = new ConfigStore(file, workspaceFile)
    const loaded = await upgraded.load()
    expect(loaded.warning).toBeUndefined()
    expect(loaded.config.preferences.quickCommands).toEqual(quickCommands)
    await upgraded.savePreferences({ ...loaded.config.preferences, shellName: null })
    expect(JSON.parse(await readFile(file, 'utf8')).settings.quickCommands).toEqual(quickCommands)
    expect((await new ConfigStore(file, workspaceFile).load()).config.preferences).toMatchObject({
      shellName: null,
      shellPath: '/bin/bash',
    })
  })

  it('persists terminal GPU acceleration settings', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    for (const terminalGpuAcceleration of ['on', 'off', 'auto'] as const) {
      await store.savePreferences({ ...store.snapshot().preferences, terminalGpuAcceleration })
      expect(
        (await new ConfigStore(file, workspaceFile).load()).config.preferences
          .terminalGpuAcceleration,
      ).toBe(terminalGpuAcceleration)
    }
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ projects: [] })
  })

  it('persists file icon theme settings', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    for (const fileIconTheme of ['material', 'default'] as const) {
      await store.savePreferences(preferences({ ...store.snapshot().preferences, fileIconTheme }))
      expect(
        (await new ConfigStore(file, workspaceFile).load()).config.preferences.fileIconTheme,
      ).toBe(fileIconTheme)
    }
  })

  it('defaults and persists preview reuse settings', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    expect(
      preferences({ ...DEFAULT_CONFIG.preferences, reusePreviewTabs: undefined }).reusePreviewTabs,
    ).toBe(true)
    for (const reusePreviewTabs of [false, true]) {
      await store.savePreferences(
        preferences({ ...store.snapshot().preferences, reusePreviewTabs }),
      )
      expect(
        (await new ConfigStore(file, workspaceFile).load()).config.preferences.reusePreviewTabs,
      ).toBe(reusePreviewTabs)
    }
  })

  it.each(invalidValues([null, 0, 'false', [], {}]))(
    'rejects invalid preview reuse value: $label',
    ({ value }) => {
      expect(() => preferences({ ...DEFAULT_CONFIG.preferences, reusePreviewTabs: value })).toThrow(
        '预览标签复用选项无效',
      )
    },
  )

  it('defaults and persists terminal close confirmation settings', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    expect(
      preferences({ ...DEFAULT_CONFIG.preferences, confirmCloseRunningTerminal: undefined })
        .confirmCloseRunningTerminal,
    ).toBe(true)
    for (const confirmCloseRunningTerminal of [false, true]) {
      await store.savePreferences(
        preferences({ ...store.snapshot().preferences, confirmCloseRunningTerminal }),
      )
      expect(
        (await new ConfigStore(file, workspaceFile).load()).config.preferences
          .confirmCloseRunningTerminal,
      ).toBe(confirmCloseRunningTerminal)
    }
  })

  it.each(invalidValues([null, 0, 'false', [], {}]))(
    'rejects invalid terminal close confirmation value: $label',
    ({ value }) => {
      expect(() =>
        preferences({ ...DEFAULT_CONFIG.preferences, confirmCloseRunningTerminal: value }),
      ).toThrow('终端关闭确认选项无效')
    },
  )

  it('persists notification enablement settings', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    for (const notificationsEnabled of [false, true]) {
      await store.savePreferences(
        preferences({ ...store.snapshot().preferences, notificationsEnabled }),
      )
      expect(
        (await new ConfigStore(file, workspaceFile).load()).config.preferences.notificationsEnabled,
      ).toBe(notificationsEnabled)
    }
  })

  it.each(invalidValues([null, 0, 'false']))(
    'rejects invalid notification enablement value: $label',
    ({ value }) => {
      expect(() =>
        preferences({ ...DEFAULT_CONFIG.preferences, notificationsEnabled: value }),
      ).toThrow('通知开关选项无效')
    },
  )

  it('persists turn completion notification settings', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    for (const turnCompleteNotification of ['never', 'unfocused', 'always'] as const) {
      await store.savePreferences(
        preferences({ ...store.snapshot().preferences, turnCompleteNotification }),
      )
      expect(
        (await new ConfigStore(file, workspaceFile).load()).config.preferences
          .turnCompleteNotification,
      ).toBe(turnCompleteNotification)
    }
  })

  it.each(invalidValues([null, false, 1, 'invalid', {}, []]))(
    'rejects invalid turn completion notification value: $label',
    ({ value }) => {
      expect(() =>
        preferences({ ...DEFAULT_CONFIG.preferences, turnCompleteNotification: value }),
      ).toThrow('轮次完成通知选项无效')
    },
  )

  it('reads built-in and custom notification sounds', async () => {
    const customSound = { path: join(root, '提示音 sound.MP3') }
    const audio = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00')
    await writeFile(customSound.path, audio)
    const source = `data:audio/mpeg;base64,${audio.toString('base64')}`
    expect(await readNotificationSound(customSound)).toBe(source)
    expect(await readNotificationSound('system')).toBeUndefined()
    expect(await readNotificationSound('none')).toBeUndefined()
  })

  it.each([
    ['missing.mp3', '重新选择'],
    ['sound.txt', '音频文件'],
  ])('rejects notification sound file %s', async (name, message) => {
    await expect(readNotificationSound({ path: join(root, name) })).rejects.toThrow(message)
  })

  it.each([0, 5 * 1024 * 1024 + 1])('rejects notification audio of %i bytes', async (size) => {
    const path = join(root, 'invalid.wav')
    await writeFile(path, Buffer.alloc(size))
    await expect(readNotificationSound({ path })).rejects.toThrow('不能为空，且不能超过 5 MB')
  })

  it('persists built-in and custom notification sounds', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    const customSound = { path: join(root, '提示音 sound.MP3') }
    await writeFile(customSound.path, Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00'))
    for (const notificationSound of ['system', 'none', customSound] satisfies NotificationSound[]) {
      await store.savePreferences(
        preferences({ ...store.snapshot().preferences, notificationSound }),
      )
      expect(
        (await new ConfigStore(file, workspaceFile).load()).config.preferences.notificationSound,
      ).toEqual(notificationSound)
    }
  })

  it.each(
    invalidValues([
      null,
      false,
      1,
      'custom',
      'invalid',
      '/tmp/sound.mp3',
      {},
      [],
      { path: '/tmp/a.txt' },
    ]),
  )('rejects invalid notification sound: $label', ({ value }) => {
    expect(() => preferences({ ...DEFAULT_CONFIG.preferences, notificationSound: value })).toThrow(
      '通知提示音选项无效',
    )
  })

  it.each(['relative.mp3', 'https://example.com/a.mp3', '/tmp/a\0.mp3'])(
    'rejects invalid notification sound path: %s',
    (path) => {
      expect(() =>
        preferences({ ...DEFAULT_CONFIG.preferences, notificationSound: { path } }),
      ).toThrow()
    },
  )

  it.each(['two-tone', 'bong', 'thump', 'blip', 'sonar', 'blop', 'ding', 'clack', 'beep'])(
    'normalizes obsolete notification sound %s in the notifications section',
    async (oldSound) => {
      await writeFile(
        file,
        JSON.stringify({
          projects: [],
          settings: { notifications: { sound: oldSound, enabled: false } },
        }),
      )
      const loaded = await new ConfigStore(file, workspaceFile).load()
      expect(loaded.warning).toBeUndefined()
      expect(loaded.config.preferences.notificationSound).toBe('system')
      expect(loaded.config.preferences.notificationsEnabled).toBe(false)
    },
  )

  it.each(['profile', 'current'])(
    'migrates v2 projects and Worktree bindings from the %s path',
    async (location) => {
      const legacy = join(root, 'legacy-config.json')
      const projectPath = join(root, 'project')
      const record = {
        id: randomUUID(),
        projectPath,
        path: join(root, 'worktree'),
        repoCommonDir: join(projectPath, '.git'),
        repoId: 'a'.repeat(24),
        origin: 'created',
        registeredAt: new Date().toISOString(),
      }
      const base = { id: randomUUID(), kind: 'local', projectPath, name: 'Base' }
      const worktree = {
        id: randomUUID(),
        kind: 'git-worktree',
        projectPath,
        name: 'Feature',
        worktreeId: record.id,
      }
      const original = JSON.stringify({
        version: 2,
        recentProjects: [projectPath],
        preferences: { ...DEFAULT_CONFIG.preferences, theme: 'dark' },
        worktreeRecords: [record],
        layout: { workspaces: [base, worktree], tabs: [], selectedWorkspaces: {}, activeTabs: {} },
      })
      await writeFile(location === 'profile' ? legacy : file, original)
      const { config, warning } = await new ConfigStore(file, workspaceFile, legacy).load()
      expect(warning).toBeUndefined()
      expect(config.projects).toEqual([projectPath])
      expect(config.preferences.theme).toBe('dark')
      expect(config.worktreeRecords).toEqual([record])
      expect(config.layout?.workspaces).toEqual([base, worktree])
      const backup =
        location === 'profile'
          ? legacy
          : join(
              root,
              (await readdir(root)).find((name) => name.startsWith('config.json.v2-'))!,
            )
      expect(await readFile(backup, 'utf8')).toBe(original)
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
        projects: [projectPath],
        settings: { appearance: { theme: 'dark' } },
      })
      expect((await new ConfigStore(file, workspaceFile, legacy).load()).config).toEqual(config)
    },
  )

  it('does not overwrite or mix in old layout when a new workspace state already exists', async () => {
    const projectPath = join(root, 'project')
    const oldWorkspace = { id: randomUUID(), kind: 'local', projectPath, name: 'Old layout' }
    await writeFile(
      file,
      JSON.stringify({
        version: 2,
        recentProjects: [projectPath],
        preferences: DEFAULT_CONFIG.preferences,
        worktreeRecords: [],
        layout: { workspaces: [oldWorkspace], tabs: [], selectedWorkspaces: {}, activeTabs: {} },
      }),
    )
    await mkdir(join(root, 'state'))
    const current = JSON.stringify({ worktree: [] })
    await writeFile(workspaceFile, current)
    const { config, warning } = await new ConfigStore(file, workspaceFile).load()
    expect(warning).toBeUndefined()
    expect(config.layout?.workspaces[0].id).not.toBe(oldWorkspace.id)
    expect(await readFile(workspaceFile, 'utf8')).toBe(current)
  })

  it('reads projects and drops obsolete config fields on save, not on load', async () => {
    const projects = ['/tmp/中文 项目']
    const original = JSON.stringify({
      projects,
      version: 1,
      recentProjects: ['/tmp/ignored'],
      preferences: { ...DEFAULT_CONFIG.preferences, theme: 'dark', scrollback: 20000 },
      layout: { workspaces: [{}], tabs: [] },
      worktreeRecords: [null],
    })
    await writeFile(file, original)
    const store = new ConfigStore(file, workspaceFile)
    const loaded = await store.load()
    expect(loaded.warning).toBeUndefined()
    expect(loaded.config).toMatchObject({
      ...DEFAULT_CONFIG,
      projects,
      layout: { workspaces: [{ projectPath: projects[0], kind: 'local' }] },
    })
    expect(await readFile(file, 'utf8')).toBe(original)
    await store.addProject('/tmp/other')
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      projects: [...projects, '/tmp/other'],
    })
    expect(JSON.parse(await readFile(workspaceFile, 'utf8')).worktree).toEqual([])
  })
  it('persists custom and empty open-with lists', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    const custom = [
      { id: 'editor', name: 'Editor', command: '/opt/editor', arguments: '--folder {path}' },
    ]
    for (const openWith of [custom, []]) {
      await store.savePreferences({
        ...store.snapshot().preferences,
        openWith,
        preferredOpenerId: 'editor',
      })
      const restored = (await new ConfigStore(file, workspaceFile).load()).config.preferences
      expect(restored.openWith).toEqual(openWith)
      expect(restored.preferredOpenerId).toBe('editor')
      expect(
        preferredWorkspaceOpener({
          preferences: restored,
          workspaceOpeners: openWith,
        })?.id,
      ).toBe(openWith.length ? 'editor' : undefined)
    }
    for (const preferredOpenerId of ['', '../editor', 12, null]) {
      expect(() => preferences({ ...DEFAULT_CONFIG.preferences, preferredOpenerId })).toThrow(
        '默认打开方式标识无效',
      )
    }
  })
  it('persists project grouping with exclusive membership, independent collapse state and non-destructive removal', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    await store.addProject('/tmp/first')
    await store.addProject('/tmp/second')
    const first = await store.changeProjectGrouping({ type: 'create', name: ' 公司项目 ' })
    const firstId = first.groups[0].id
    expect(first.groups[0]).toMatchObject({ name: '公司项目', projects: [], collapsed: false })
    const second = await store.changeProjectGrouping({
      type: 'create',
      name: '个人项目',
      projectPath: '/tmp/second',
    })
    const secondId = second.groups[1].id
    expect(second.groups[1]).toMatchObject({
      name: '个人项目',
      projects: ['/tmp/second'],
      collapsed: false,
    })
    const workspace = {
      id: randomUUID(),
      projectPath: '/tmp/first',
      name: '工作区',
      kind: 'local' as const,
    }
    const tab = {
      id: randomUUID(),
      projectPath: '/tmp/first',
      workspaceId: workspace.id,
      title: 'Agent',
    }
    await store.saveLayout({
      workspaces: [workspace],
      tabs: [tab],
      selectedProject: '/tmp/first',
      selectedWorkspaces: { '/tmp/first': workspace.id },
      activeTabs: { [workspace.id]: tab.id },
    })
    const layout = store.snapshot().layout
    await store.changeProjectGrouping({ type: 'move', projectPath: '/tmp/first', groupId: firstId })
    await store.changeProjectGrouping({
      type: 'move',
      projectPath: '/tmp/first',
      groupId: secondId,
    })
    await Promise.all([
      store.changeProjectGrouping({ type: 'rename', id: secondId, name: '工具' }),
      store.changeProjectGrouping({ type: 'collapse', id: secondId, collapsed: true }),
    ])
    const restored = (await new ConfigStore(file, workspaceFile).load()).config
    expect(restored.projectGrouping).toEqual({
      groups: [
        { id: firstId, name: '公司项目', projects: [], collapsed: false },
        { id: secondId, name: '工具', projects: ['/tmp/second', '/tmp/first'], collapsed: true },
      ],
    })
    await store.changeProjectGrouping({ type: 'move', projectPath: '/tmp/first', groupId: null })
    expect(store.snapshot().projectGrouping).toMatchObject({
      groups: [{ projects: [] }, { projects: ['/tmp/second'] }],
    })
    await store.changeProjectGrouping({
      type: 'move',
      projectPath: '/tmp/first',
      groupId: secondId,
    })
    await store.changeProjectGrouping({ type: 'remove', id: secondId })
    expect(store.snapshot()).toMatchObject({
      projects: ['/tmp/first', '/tmp/second'],
      layout,
      worktreeRecords: [],
    })
    expect(store.snapshot().projectGrouping?.groups.map((group) => group.id)).toEqual([firstId])
    expect((await new ConfigStore(file, workspaceFile).load()).config.projectGrouping).toEqual(
      store.snapshot().projectGrouping,
    )
  })

  it('rejects invalid project grouping changes without replacing persisted data', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    await store.addProject('/tmp/project')
    const grouping = await store.changeProjectGrouping({ type: 'create', name: '项目' })
    const id = grouping.groups[0].id
    const before = await readFile(file, 'utf8')
    for (const change of [
      { type: 'create', name: ' ' },
      { type: 'create', name: '未分组' },
      { type: 'create', name: '项目' },
      { type: 'rename', id, name: 'a'.repeat(81) },
      { type: 'create', name: '新分组', projectPath: '/tmp/missing' },
      { type: 'move', projectPath: '/tmp/missing', groupId: id },
      { type: 'move', projectPath: '../project', groupId: id },
      { type: 'move', projectPath: '/tmp/project', groupId: randomUUID() },
      { type: 'remove', id: randomUUID() },
      { type: 'collapse', id, collapsed: 'yes' },
    ]) {
      await expect(store.changeProjectGrouping(change)).rejects.toThrow()
      expect(await readFile(file, 'utf8')).toBe(before)
      expect(store.snapshot().projectGrouping).toEqual(grouping)
    }
    const invalid = {
      ...store.snapshot(),
      projectGrouping: {
        ...grouping,
        groups: [grouping.groups[0], { ...grouping.groups[0], id: randomUUID() }],
      },
    }
    await writeFile(file, JSON.stringify(invalid))
    const blocked = new ConfigStore(file, workspaceFile)
    expect((await blocked.load()).warning).toContain('原文件已保留')
    await expect(blocked.changeProjectGrouping({ type: 'create', name: '新分组' })).rejects.toThrow(
      '原文件已保留',
    )
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(invalid)
  })

  it('prunes project grouping on removal and reload while keeping empty groups', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    await store.addProject('/tmp/old')
    await store.addProject('/tmp/removed')
    const grouping = await store.changeProjectGrouping({ type: 'create', name: '保留分组' })
    const id = grouping.groups[0].id
    await store.changeProjectGrouping({ type: 'move', projectPath: '/tmp/old', groupId: id })
    await store.changeProjectGrouping({ type: 'move', projectPath: '/tmp/removed', groupId: id })
    await store.removeProject('/tmp/removed')
    expect(store.snapshot().projectGrouping?.groups[0].projects).toEqual(['/tmp/old'])
    await store.removeProject('/tmp/old')
    expect(store.snapshot().projectGrouping?.groups[0]).toMatchObject({ id, projects: [] })
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.projectGrouping.groups[0].projects = ['/tmp/old']
    await writeFile(file, JSON.stringify(saved))
    expect(
      (await new ConfigStore(file, workspaceFile).load()).config.projectGrouping?.groups[0]
        .projects,
    ).toEqual([])
    delete saved.projectGrouping
    await writeFile(file, JSON.stringify(saved))
    const legacy = await new ConfigStore(file, workspaceFile).load()
    expect(legacy.warning).toBeUndefined()
    expect(legacy.config.projectGrouping).toBeUndefined()
  })

  it('keeps the first 20 projects and rejects extra concurrent additions without reordering', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    const expected = Array.from({ length: 20 }, (_, i) => `/tmp/p${i}`)
    const results = await Promise.allSettled(
      [...expected, '/tmp/overflow-1', '/tmp/overflow-2'].map((path) => store.addProject(path)),
    )
    expect(results.map((result) => result.status)).toEqual([
      ...expected.map(() => 'fulfilled'),
      'rejected',
      'rejected',
    ])
    await store.addProject(expected[0])
    expect((await new ConfigStore(file, workspaceFile).load()).config.projects).toEqual(expected)
  })
  it.each([
    '{broken',
    '{"recentProjects":[]}',
    '{"projects":null}',
    '{"projects":[],"settings":null}',
    '{"projects":[],"settings":{"terminal":[]}}',
    '{"projects":[],"settings":{"terminal":{"appearance":null}}}',
    '{"projects":[],"settings":{"terminal":{"scrollback":0}}}',
  ])('preserves invalid configuration without overwriting it: %s', async (text) => {
    await writeFile(file, text)
    const store = new ConfigStore(file, workspaceFile)
    expect((await store.load()).warning).toContain('原文件已保留')
    await expect(store.addProject('/tmp/project')).rejects.toThrow('原文件已保留')
    expect(await readFile(file, 'utf8')).toBe(text)
  })
  it('persists removal even for missing directories and allows adding them again', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    await store.addProject('/missing/中文 项目')
    await store.addProject('/tmp/other')
    await store.removeProject('/missing/中文 项目')
    expect((await new ConfigStore(file, workspaceFile).load()).config.projects).toEqual([
      '/tmp/other',
    ])
    await store.addProject('/missing/中文 项目')
    expect(store.snapshot().projects).toEqual(['/tmp/other', '/missing/中文 项目'])
  })
  it('persists layout atomically, prunes deleted projects, and rejects invalid owners without replacing valid data', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    const path = '/tmp/project'
    const workspace = { ...(await store.addProject(path)), name: '中文 workspace' }
    const tab = { id: randomUUID(), projectPath: path, workspaceId: workspace.id, title: 'Agent' }
    const sibling = { ...tab, id: randomUUID(), title: 'Shell' }
    const split = {
      type: 'split' as const,
      id: randomUUID(),
      direction: 'horizontal' as const,
      ratio: 0.6,
      children: [
        { type: 'terminal' as const, id: tab.id },
        { type: 'terminal' as const, id: sibling.id },
      ],
    }
    const group = { id: tab.id, root: split, activePaneId: sibling.id }
    const layout = {
      workspaces: [workspace],
      tabs: [tab, sibling],
      terminalLayouts: [group],
      selectedProject: path,
      selectedWorkspaces: { [path]: workspace.id },
      activeTabs: { [workspace.id]: tab.id },
    }
    const configBefore = await readFile(file, 'utf8')
    await store.saveLayout(layout)
    const windowState = { width: 1240, height: 800, maximized: true }
    await store.saveLayout(undefined, windowState)
    expect(await readFile(file, 'utf8')).toBe(configBefore)
    const restored = new ConfigStore(file, workspaceFile)
    expect((await restored.load()).config.layout).toEqual(layout)
    expect(restored.windowState).toEqual(windowState)
    const before = await readFile(workspaceFile, 'utf8')
    await expect(
      store.saveLayout({ ...layout, tabs: [{ ...tab, workspaceId: randomUUID() }] }),
    ).rejects.toThrow('所属工作区')
    await expect(
      store.saveLayout({ ...layout, workspaces: [workspace, workspace] }),
    ).rejects.toThrow('重复')
    await expect(
      store.saveLayout({ ...layout, workspaces: [{ ...workspace, projectPath: '/unknown' }] }),
    ).rejects.toThrow('未打开')
    for (const invalid of [
      { ...split, ratio: 0 },
      { ...split, ratio: 1 },
      { ...split, ratio: NaN },
      { ...split, direction: 'diagonal' },
      { ...split, children: [split.children[0]] },
      { ...split, children: [split.children[0], split.children[0]] },
      { ...split, children: [split.children[0], { type: 'terminal', id: randomUUID() }] },
    ])
      await expect(
        store.saveLayout({ ...layout, terminalLayouts: [{ ...group, root: invalid }] }),
      ).rejects.toThrow('拆分')
    await expect(store.saveLayout({ ...layout, terminalLayouts: [group, group] })).rejects.toThrow(
      '重复',
    )
    await expect(
      store.saveLayout({ ...layout, terminalLayouts: [{ ...group, activePaneId: randomUUID() }] }),
    ).rejects.toThrow('焦点')
    const other = { ...workspace, id: randomUUID() }
    await expect(
      store.saveLayout({
        ...layout,
        workspaces: [workspace, other],
        tabs: [tab, { ...sibling, workspaceId: other.id }],
      }),
    ).rejects.toThrow('跨工作区')
    expect(await readFile(workspaceFile, 'utf8')).toBe(before)
    await store.removeProject(path)
    expect((await new ConfigStore(file, workspaceFile).load()).config.layout).toEqual({
      workspaces: [],
      tabs: [],
      terminalLayouts: [],
      selectedWorkspaces: {},
      activeTabs: {},
    })
  })
  it('leaves both files unchanged at capacity and accepts a new project after removal', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    const first = '/tmp/first'
    const workspace = await store.addProject(first)
    await store.saveLayout({
      workspaces: [workspace],
      tabs: [],
      selectedProject: first,
      selectedWorkspaces: {},
      activeTabs: {},
    })
    for (let index = 0; index < 19; index++) await store.addProject(`/tmp/project-${index}`)
    const paths = [file, workspaceFile]
    const before = await Promise.all(paths.map((path) => readFile(path, 'utf8')))
    await expect(store.addProject('/tmp/overflow')).rejects.toThrow('最多添加 20 个项目')
    expect(await Promise.all(paths.map((path) => readFile(path, 'utf8')))).toEqual(before)
    await store.removeProject('/tmp/project-0')
    await store.addProject('/tmp/overflow')
    const restored = await new ConfigStore(file, workspaceFile).load()
    expect(restored.warning).toBeUndefined()
    expect(restored.config.projects).toContain('/tmp/overflow')
    expect(restored.config.layout?.workspaces).toContainEqual(workspace)
  })
  it.each(['config', 'workspace'])(
    'commits membership before layout cleanup (%s write fails)',
    async (part) => {
      const store = new ConfigStore(file, workspaceFile)
      const workspace = await store.addProject('/tmp/p')
      const blocked = part === 'config' ? file : workspaceFile
      const backup = `${blocked}.bak`
      await rename(blocked, backup)
      await mkdir(blocked)
      if (part === 'config') {
        const before = await readFile(workspaceFile, 'utf8')
        await expect(store.removeProject(workspace.projectPath)).rejects.toThrow()
        expect(await readFile(workspaceFile, 'utf8')).toBe(before)
        await expect(store.addProject('/tmp/not-committed')).rejects.toThrow()
        expect(store.snapshot().layout?.workspaces).toEqual([workspace])
      } else {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
          await store.removeProject(workspace.projectPath)
          expect(warn).toHaveBeenCalledOnce()
        } finally {
          warn.mockRestore()
        }
      }
      await rm(blocked, { recursive: true })
      await rename(backup, blocked)
      const { config, warning } = await new ConfigStore(file, workspaceFile).load()
      expect(warning).toBeUndefined()
      expect(config.projects).toEqual(part === 'config' ? [workspace.projectPath] : [])
      expect(config.layout?.workspaces).toEqual(part === 'config' ? [workspace] : [])
    },
  )

  it('loads all existing projects even over the limit and repairs missing base workspaces', async () => {
    const projects = Array.from({ length: 21 }, (_, index) => `/tmp/project-${index}`)
    await writeFile(file, JSON.stringify({ projects }))
    const store = new ConfigStore(file, workspaceFile)
    const { config, warning } = await store.load()
    expect(warning).toBeUndefined()
    expect(config.projects).toEqual(projects)
    expect(config.layout?.workspaces.map((workspace) => workspace.projectPath)).toEqual(projects)
    await expect(store.addProject(projects.at(-1)!)).resolves.toEqual(
      config.layout?.workspaces.at(-1),
    )
    await expect(store.addProject('/tmp/overflow')).rejects.toThrow('最多添加 20 个项目')
  })

  it('validates V2 worktree bindings and keeps registry ownership independent of layout writes', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.load()
    const path = '/tmp/project'
    const base = await store.addProject(path)
    const record = {
      id: randomUUID(),
      projectPath: path,
      repoCommonDir: '/tmp/project/.git',
      repoId: 'a'.repeat(24),
      path: '/tmp/managed/worktree',
      origin: 'created' as const,
      registeredAt: new Date().toISOString(),
    }
    await store.registerWorktree(record)
    const workspace = {
      id: randomUUID(),
      projectPath: path,
      name: 'Feature',
      kind: 'git-worktree' as const,
      worktreeId: record.id,
    }
    const layout = {
      workspaces: [base, workspace],
      tabs: [],
      selectedWorkspaces: {},
      activeTabs: {},
    }
    await expect(store.saveLayout(layout)).rejects.toThrow('Main')
    await store.registerWorktree(record, workspace)
    const target = { projectPath: path, workspaceId: base.id }
    await expect(store.closeWorkspace(target)).rejects.toThrow('至少保留一个基础工作区')
    const sibling = { ...base, id: randomUUID() }
    await store.saveLayout({ ...layout, workspaces: [base, sibling, workspace] })
    await store.closeWorkspace(target)
    await expect(store.closeWorkspace({ ...target, workspaceId: sibling.id })).rejects.toThrow(
      '至少保留一个基础工作区',
    )
    await store.saveLayout({ ...layout, workspaces: [base, workspace] })
    await store.closeWorkspace({ ...target, workspaceId: sibling.id })
    await store.saveLayout(layout)
    await store.reserveWorktreeName(record.repoId, 'MERCURY')
    await store.reserveWorktreeName(record.repoId, 'mercury')
    expect(store.snapshot().worktreeNameHistory).toEqual({
      [record.repoId]: ['worktree', 'mercury'],
    })
    const before = await readFile(workspaceFile, 'utf8')
    expect(JSON.parse(before)).toEqual({ layout, worktree: [record] })
    for (const name of ['', '.', '..', '../mars', 'mars\0venus'])
      await expect(store.reserveWorktreeName(record.repoId, name)).rejects.toThrow('名称历史')
    await expect(store.reserveWorktreeName('__proto__', 'mars')).rejects.toThrow('名称历史')
    for (const workspaces of [
      [{ ...workspace, worktreeId: randomUUID() }],
      [workspace, { ...workspace, id: randomUUID() }],
      [{ ...workspace, kind: 'local' }],
      [{ ...workspace, kind: undefined }],
    ])
      await expect(store.saveLayout({ ...layout, workspaces })).rejects.toThrow()
    for (const invalid of [
      { ...record, path: 'relative' },
      { ...record, id: randomUUID(), path: '/tmp/a/../b' },
      { ...record, id: randomUUID() },
      { ...record, path: '/tmp/unique' },
      { ...record, id: randomUUID(), path: '/tmp/unique', origin: 'forged' },
    ])
      await expect(store.registerWorktree(invalid as typeof record)).rejects.toThrow()
    expect(await readFile(workspaceFile, 'utf8')).toBe(before)
    await store.saveLayout({ ...layout, worktreeRecords: [] })
    expect(store.snapshot().worktreeRecords).toEqual([record])
    const restored = await new ConfigStore(file, workspaceFile).load()
    expect(restored.warning).toBeUndefined()
    expect(restored.config.layout?.workspaces).toEqual([base, workspace])
    expect(restored.config.worktreeNameHistory).toEqual({
      [record.repoId]: ['worktree', 'mercury'],
    })
    await writeFile(
      workspaceFile,
      JSON.stringify({ worktree: [record], layout: { ...layout, workspaces: [workspace] } }),
    )
    const repaired = new ConfigStore(file, workspaceFile)
    const repairedLayout = (await repaired.load()).config.layout!
    expect(repairedLayout.workspaces).toEqual([
      workspace,
      expect.objectContaining({ kind: 'local', projectPath: path }),
    ])
    await repaired.saveLayout(repairedLayout)
    expect((await new ConfigStore(file, workspaceFile).load()).config.layout).toEqual(
      repairedLayout,
    )
  })
  it('preserves malformed worktree history or workspace state and blocks writes', async () => {
    const store = new ConfigStore(file, workspaceFile)
    await store.addProject('/tmp/p')
    const layout = { workspaces: [], tabs: [], selectedWorkspaces: {}, activeTabs: {} }
    await store.saveLayout(layout)
    const saved = await readFile(file, 'utf8')
    for (const [path, data] of [
      [file, { ...JSON.parse(saved), worktreeNameHistory: null }],
      [file, { ...JSON.parse(saved), worktreeNameHistory: { invalid: ['mars'] } }],
      [file, { ...JSON.parse(saved), worktreeNameHistory: { ['a'.repeat(24)]: ['../mars'] } }],
      [workspaceFile, { worktree: null }],
      [workspaceFile, { worktree: [], layout: { ...layout, workspaces: [{}] } }],
    ] as const) {
      const text = JSON.stringify(data)
      await writeFile(path, text)
      const blocked = new ConfigStore(file, workspaceFile)
      expect((await blocked.load()).warning).toContain(path)
      expect(blocked.canSaveLayout).toBe(false)
      expect(blocked.snapshot().projects).toEqual(path === file ? [] : ['/tmp/p'])
      await expect(blocked.saveLayout(layout)).rejects.toThrow('原文件已保留')
      expect(await readFile(path, 'utf8')).toBe(text)
      if (path === file) await writeFile(file, saved)
    }
  })
})
