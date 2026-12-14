import {
  constants,
  copyFile,
  link,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parseWorktreeSetupRules, worktreeSetupRulesSchema } from '../../shared/worktree-setup'
import { pendingHostedReviewSchema } from '../../shared/code-hosting'
import type { PendingHostedReview } from '../../shared/code-hosting'
import { z } from 'zod'
import {
  projectGroupingChangeSchema,
  projectGroupingSchema,
  pruneProjectGrouping,
} from '../../shared/project-groups'
import type { ProjectGrouping } from '../../shared/project-groups'
import { pruneTerminalLayouts } from '../../shared/terminal-layout'
import { DEFAULT_CONFIG } from '../../shared/contracts'
import type {
  AppConfig,
  Preferences,
  ProjectWorkspace,
  WorkspaceLayout,
  WorkspaceTarget,
  WorktreeRecord,
} from '../../shared/contracts'
import { absolutePath, workspaceLayout, worktreeNameHistory, worktreeRecords } from '../validation'
import { preferences as readLegacyPreferences } from '../validation/preferences'
import { readConfigSettings, writeConfigSettings } from './config-settings'
import type { ConfigFile } from './config-settings'

const MAX_PROJECTS = 20

const windowStateSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  maximized: z.boolean(),
})
export type WindowState = z.infer<typeof windowStateSchema>

export interface WorkspaceStateFile {
  windowState?: WindowState
  worktree: WorktreeRecord[]
  layout?: WorkspaceLayout
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function writeJson(
  file: string,
  value: ConfigFile | WorkspaceStateFile,
  createOnly = false,
): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    if (createOnly) await link(temp, file)
    else await rename(temp, file)
  } finally {
    await unlink(temp).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== 'ENOENT') console.warn('未能清理临时配置文件。', cause)
    })
  }
}

export class ConfigStore {
  private config: AppConfig = structuredClone(DEFAULT_CONFIG)
  private savedSettings: unknown
  private queue: Promise<unknown> = Promise.resolve()
  private loadError?: string
  private workspaceLoadError?: string
  private workspaceDirty = false
  private savedWindowState?: WindowState

  get windowState(): WindowState | undefined {
    return this.savedWindowState
  }

  constructor(
    private readonly file: string,
    private readonly workspaceFile: string,
    private readonly legacyFile?: string,
  ) {}

  async load(): Promise<{ config: AppConfig; warning?: string }> {
    let source = this.file
    try {
      let value = await readJson(source)
      if (value === undefined && this.legacyFile) {
        source = this.legacyFile
        value = await readJson(source)
      }
      const { config, settings, legacy } = this.readConfig(value)
      if (legacy || (value !== undefined && source !== this.file)) {
        const {
          layout,
          worktreeRecords: worktree,
          preferences: _preferences,
          ...configFile
        } = config
        // Commit the split state first, so retrying after an interruption still has the old config.
        if (legacy && (await readJson(this.workspaceFile)) === undefined)
          await writeJson(this.workspaceFile, { layout, worktree }, true)
        if (source === this.file)
          await copyFile(source, `${source}.v2-${randomUUID()}.bak`, constants.COPYFILE_EXCL)
        await writeJson(this.file, { ...configFile, settings }, source !== this.file)
      }
      this.config = config
      this.savedSettings = settings
    } catch (error) {
      this.loadError = this.readWarning(source, error)
      return { config: this.snapshot(), warning: this.loadError }
    }

    const next = this.snapshot()
    try {
      const value = await readJson(this.workspaceFile)
      if (value !== undefined) {
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new Error('工作区状态不是对象')
        const { worktree, layout, windowState } = value as Record<keyof WorkspaceStateFile, unknown>
        this.savedWindowState = windowStateSchema.safeParse(windowState).data
        const records = worktreeRecords(worktree)
        next.layout = layout === undefined ? undefined : workspaceLayout(layout, undefined, records)
        next.worktreeRecords = records
      }
    } catch (error) {
      this.workspaceLoadError = this.readWarning(this.workspaceFile, error)
    }
    const diskLayout = structuredClone(next.layout)
    const projects = new Set(next.projects)
    this.removeLayoutWorkspaces(next, (entry) => !projects.has(entry.projectPath))
    for (const path of projects) this.ensureBaseWorkspace(next, path)
    this.workspaceDirty = !isDeepStrictEqual(diskLayout, next.layout)
    this.config = next
    return { config: this.snapshot(), warning: this.workspaceLoadError }
  }

  private readWarning(file: string, error: unknown): string {
    return `无法读取配置，原文件已保留。请修复或移走 ${file} 后重启。${error instanceof Error ? error.message : ''}`
  }

  private ensureBaseWorkspace(config: AppConfig, projectPath: string): ProjectWorkspace {
    const layout = (config.layout ??= {
      workspaces: [],
      tabs: [],
      selectedWorkspaces: {},
      activeTabs: {},
    })
    const existing = layout.workspaces.find(
      (workspace) => workspace.projectPath === projectPath && workspace.kind === 'local',
    )
    if (existing) return existing
    const workspace = { id: randomUUID(), projectPath, kind: 'local', name: '工作区' } as const
    layout.workspaces.push(workspace)
    return workspace
  }

  private readConfig(value: unknown): {
    config: AppConfig
    settings?: ConfigFile['settings']
    legacy?: boolean
  } {
    if (value === undefined) return { config: structuredClone(DEFAULT_CONFIG) }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('配置不是对象')
    const data = value as Record<string, unknown>
    const legacy =
      data.projects === undefined && data.version === 2 && Array.isArray(data.recentProjects)
    const projects = legacy ? data.recentProjects : data.projects
    if (!Array.isArray(projects)) throw new Error('配置的 projects 项目列表无效。')
    const preferences = legacy
      ? readLegacyPreferences(data.preferences)
      : readConfigSettings(data.settings)
    const next: AppConfig = {
      projects: [...new Set(projects.map(absolutePath))],
      preferences,
      worktreeRecords: legacy ? worktreeRecords(data.worktreeRecords) : [],
    }
    if (legacy && data.layout !== undefined)
      next.layout = workspaceLayout(data.layout, next.projects, next.worktreeRecords)
    if (data.projectGrouping !== undefined) {
      const grouping = projectGroupingSchema.parse(data.projectGrouping)
      for (const group of grouping.groups) group.projects = group.projects.map(absolutePath)
      next.projectGrouping = pruneProjectGrouping(
        projectGroupingSchema.parse(grouping),
        next.projects,
      )
    }
    if (data.worktreeSetups !== undefined) {
      if (
        !data.worktreeSetups ||
        typeof data.worktreeSetups !== 'object' ||
        Array.isArray(data.worktreeSetups) ||
        Object.keys(data.worktreeSetups).length > 1000
      )
        throw new Error('Worktree 初始化配置无效。')
      next.worktreeSetups = Object.fromEntries(
        Object.entries(data.worktreeSetups)
          .map(
            ([path, inputValue]) =>
              [absolutePath(path), parseWorktreeSetupRules(inputValue)] as const,
          )
          .filter(([, rules]) => rules.length > 0),
      )
    }
    if (data.codeHostingPendingCreates !== undefined)
      next.codeHostingPendingCreates = z
        .array(z.union([z.string().regex(/^[a-f0-9]{64}$/), pendingHostedReviewSchema]))
        .max(100)
        .parse(data.codeHostingPendingCreates)
    if (data.worktreeNameHistory !== undefined)
      next.worktreeNameHistory = worktreeNameHistory(data.worktreeNameHistory)
    const settings = legacy
      ? writeConfigSettings(preferences, DEFAULT_CONFIG.preferences, undefined)
      : (data.settings as ConfigFile['settings'])
    return { config: next, settings, legacy }
  }

  snapshot(): AppConfig {
    return structuredClone(this.config)
  }

  async addProject(value: string): Promise<ProjectWorkspace> {
    const path = absolutePath(value)
    let workspace!: ProjectWorkspace
    await this.update((config) => {
      if (!config.projects.includes(path)) {
        if (config.projects.length >= MAX_PROJECTS)
          throw new Error(`最多添加 ${MAX_PROJECTS} 个项目，请先移除一个。`)
        config.projects.push(path)
        workspace = this.ensureBaseWorkspace(config, path)
        config.layout = workspaceLayout(config.layout, config.projects, config.worktreeRecords)
      } else workspace = this.ensureBaseWorkspace(config, path)
    })
    return { ...workspace }
  }

  removeProject(path: string): Promise<void> {
    return this.update((config) => {
      config.projects = config.projects.filter((entry) => entry !== path)
      this.removeLayoutWorkspaces(config, (entry) => entry.projectPath === path)
    })
  }

  async changeProjectGrouping(value: unknown): Promise<ProjectGrouping> {
    const change = projectGroupingChangeSchema.parse(value)
    let saved!: ProjectGrouping
    await this.update((config) => {
      const grouping = config.projectGrouping || { groups: [] }
      if (change.type === 'create' || change.type === 'rename') {
        if (
          grouping.groups.some(
            (group) =>
              group.name === change.name && (change.type === 'create' || group.id !== change.id),
          )
        )
          throw new Error('已存在同名分组。')
      }
      if (change.type === 'create') {
        const path = change.projectPath ? absolutePath(change.projectPath) : undefined
        if (path && !config.projects.includes(path)) throw new Error('请先添加项目。')
        if (path) {
          for (const entry of grouping.groups)
            entry.projects = entry.projects.filter((project) => project !== path)
        }
        grouping.groups.push({
          id: randomUUID(),
          name: change.name,
          projects: path ? [path] : [],
          collapsed: false,
        })
      } else if (change.type === 'move') {
        const group = grouping.groups.find((entry) => entry.id === change.groupId)
        if (change.groupId !== null && !group) throw new Error('分组不存在，请重新选择。')
        const path = absolutePath(change.projectPath)
        if (!config.projects.includes(path)) throw new Error('请先添加项目。')
        for (const entry of grouping.groups)
          entry.projects = entry.projects.filter((project) => project !== path)
        if (group) {
          group.projects.push(path)
          group.collapsed = false
        }
      } else {
        const group = grouping.groups.find((entry) => entry.id === change.id)
        if (!group) throw new Error('分组不存在，请重新选择。')
        if (change.type === 'rename') group.name = change.name
        else if (change.type === 'collapse') group.collapsed = change.collapsed
        else grouping.groups = grouping.groups.filter((entry) => entry.id !== change.id)
      }
      config.projectGrouping = projectGroupingSchema.parse(grouping)
      saved = structuredClone(config.projectGrouping)
    })
    return saved
  }

  savePreferences(value: Preferences): Promise<void> {
    return this.update((config) => {
      config.preferences = value
    }, 'config')
  }

  saveCodeHostingPending(key: string, pending: PendingHostedReview | null): Promise<void> {
    return this.update((config) => {
      const entries = (config.codeHostingPendingCreates || []).filter(
        (entry) => (typeof entry === 'string' ? entry : entry.key) !== key,
      )
      if (pending) entries.push(pendingHostedReviewSchema.parse({ ...pending, key }))
      if (entries.length > 100) throw new Error('待确认的创建操作过多，请先核对已有 PR/MR。')
      config.codeHostingPendingCreates = entries
    })
  }

  saveWorktreeSetup(projectPath: string, value: unknown): Promise<void> {
    const path = absolutePath(projectPath)
    const rules = worktreeSetupRulesSchema.parse(value)
    return this.update((config) => {
      if (!config.projects.includes(path)) throw new Error('请先打开项目目录。')
      const definitions = { ...config.worktreeSetups }
      if (!rules.length) delete definitions[path]
      else definitions[path] = rules
      config.worktreeSetups = definitions
    })
  }

  saveLayout(value: unknown, windowState?: WindowState): Promise<void> {
    return this.update(
      (config) => {
        // Main can still capture window bounds when the renderer is unavailable.
        if (value === undefined && windowState) return
        const next = workspaceLayout(value, config.projects, config.worktreeRecords)
        for (const workspace of next.workspaces) {
          const existing = config.layout?.workspaces.find((entry) => entry.id === workspace.id)
          if (
            existing &&
            (workspace.kind !== existing.kind ||
              workspace.projectPath !== existing.projectPath ||
              workspace.worktreeId !== existing.worktreeId)
          )
            throw new Error('不能通过布局保存更改工作区目录绑定。')
          if (workspace.kind === 'git-worktree' && !existing)
            throw new Error('请通过 Main 创建或重新关联 Git 工作区。')
        }
        // A renderer snapshot can be older than a workspace just added in Main.
        const ids = new Set(next.workspaces.map((entry) => entry.id))
        next.workspaces.push(
          ...(config.layout?.workspaces.filter((entry) => !ids.has(entry.id)) || []),
        )
        config.layout = workspaceLayout(next, config.projects, config.worktreeRecords)
      },
      'workspace',
      windowState,
    )
  }

  registerWorktree(record: WorktreeRecord, workspace?: ProjectWorkspace): Promise<void> {
    return this.update((config) => {
      const existing = config.worktreeRecords.find((entry) => entry.id === record.id)
      if (existing && JSON.stringify(existing) !== JSON.stringify(record))
        throw new Error('Worktree 登记身份冲突。')
      config.worktreeRecords = worktreeRecords(
        existing ? config.worktreeRecords : [...config.worktreeRecords, record],
      )
      this.rememberWorktreeName(config, record.repoId, basename(record.path))
      if (workspace) {
        const layout = config.layout || {
          workspaces: [],
          tabs: [],
          selectedWorkspaces: {},
          activeTabs: {},
        }
        if (!layout.workspaces.some((entry) => entry.id === workspace.id))
          layout.workspaces.push(workspace)
        layout.selectedProject = workspace.projectPath
        layout.selectedWorkspaces[workspace.projectPath] = workspace.id
        config.layout = workspaceLayout(layout, config.projects, config.worktreeRecords)
      }
    })
  }

  assertBaseWorkspaceRemovable(target: WorkspaceTarget): void {
    const workspaces =
      this.config.layout?.workspaces.filter(
        (workspace) => workspace.projectPath === target.projectPath && workspace.kind === 'local',
      ) || []
    if (!workspaces.some((workspace) => workspace.id === target.workspaceId))
      throw new Error('基础工作区不存在。')
    if (workspaces.length === 1) throw new Error('每个项目至少保留一个基础工作区。')
  }

  closeWorkspace(target: WorkspaceTarget): Promise<void> {
    return this.update((config) => {
      this.assertBaseWorkspaceRemovable(target)
      this.removeLayoutWorkspaces(config, (entry) => entry.id === target.workspaceId)
    })
  }

  reserveWorktreeName(repoId: string, name: string): Promise<void> {
    return this.update((config) => this.rememberWorktreeName(config, repoId, name))
  }

  private rememberWorktreeName(config: AppConfig, repoId: string, name: string): void {
    const history = config.worktreeNameHistory || {}
    config.worktreeNameHistory = worktreeNameHistory({
      ...history,
      [repoId]: [...(Object.hasOwn(history, repoId) ? history[repoId] : []), name],
    })
  }

  forgetWorktree(id: string): Promise<void> {
    return this.update((config) => {
      const record = config.worktreeRecords.find((entry) => entry.id === id)
      if (record) this.rememberWorktreeName(config, record.repoId, basename(record.path))
      this.removeLayoutWorkspaces(
        config,
        (entry) => entry.kind === 'git-worktree' && entry.worktreeId === id,
      )
      config.worktreeRecords = config.worktreeRecords.filter((entry) => entry.id !== id)
    })
  }

  private removeLayoutWorkspaces(
    config: AppConfig,
    remove: (entry: ProjectWorkspace) => boolean,
  ): void {
    const layout = config.layout
    if (!layout) return
    const removed = new Set(layout.workspaces.filter(remove).map((entry) => entry.id))
    layout.workspaces = layout.workspaces.filter((entry) => !removed.has(entry.id))
    layout.tabs = layout.tabs.filter((entry) => !removed.has(entry.workspaceId))
    if (layout.terminalLayouts)
      layout.terminalLayouts = pruneTerminalLayouts(
        layout.terminalLayouts,
        new Set(layout.tabs.map((tab) => tab.id)),
      )
    layout.selectedWorkspaces = Object.fromEntries(
      Object.entries(layout.selectedWorkspaces).filter(([, id]) => !removed.has(id)),
    )
    layout.activeTabs = Object.fromEntries(
      Object.entries(layout.activeTabs).filter(([id]) => !removed.has(id)),
    )
    if (!layout.workspaces.some((entry) => entry.projectPath === layout.selectedProject))
      layout.selectedProject = undefined
  }

  get canSaveLayout(): boolean {
    return !this.loadError && !this.workspaceLoadError
  }

  assertWritable(): void {
    const error = this.loadError || this.workspaceLoadError
    if (error) throw new Error(error)
  }

  async flush(): Promise<void> {
    await this.queue
  }

  private update(
    change: (config: AppConfig) => void,
    force?: 'config' | 'workspace',
    windowState?: WindowState,
  ): Promise<void> {
    const operation = this.queue.then(async () => {
      if (this.loadError) throw new Error(this.loadError)
      const next = this.snapshot()
      change(next)
      if (next.projectGrouping)
        next.projectGrouping = pruneProjectGrouping(next.projectGrouping, next.projects)
      const {
        layout: previousLayout,
        worktreeRecords: previousRecords,
        ...previousConfig
      } = this.config
      const { layout, worktreeRecords: records, ...config } = next
      const adding = config.projects.length > previousConfig.projects.length
      const removing = config.projects.length < previousConfig.projects.length
      const writeWorkspace =
        (windowState !== undefined && !isDeepStrictEqual(windowState, this.savedWindowState)) ||
        (force === 'workspace' && (this.workspaceDirty || !!this.workspaceLoadError)) ||
        !isDeepStrictEqual(layout, previousLayout) ||
        !isDeepStrictEqual(records, previousRecords)
      const saveWorkspace = async () => {
        if (this.workspaceLoadError) throw new Error(this.workspaceLoadError)
        await writeJson(this.workspaceFile, {
          layout,
          worktree: records,
          windowState: windowState ?? this.savedWindowState,
        })
        if (windowState) this.savedWindowState = windowState
      }
      if (writeWorkspace && !removing && this.workspaceLoadError)
        throw new Error(this.workspaceLoadError)
      // On disk the project list commits membership; stale workspace entries are ignored on load.
      if (adding && writeWorkspace) {
        await saveWorkspace()
        this.workspaceDirty = true
      }
      if (force === 'config' || !isDeepStrictEqual(config, previousConfig)) {
        const { preferences, ...state } = config
        const settings = writeConfigSettings(
          preferences,
          previousConfig.preferences,
          this.savedSettings,
        )
        await writeJson(this.file, { ...state, settings })
        this.savedSettings = settings
        this.config = { ...this.config, ...config }
      }
      if (writeWorkspace && !adding) {
        try {
          await saveWorkspace()
        } catch (error) {
          if (!removing) throw error
          this.workspaceDirty = true
          console.warn('项目已移除，未能清理磁盘上的工作区状态。', error)
          this.config = next
          return
        }
      }
      if (writeWorkspace) this.workspaceDirty = false
      this.config = next
    })
    this.queue = operation.catch(() => {})
    return operation
  }
}
