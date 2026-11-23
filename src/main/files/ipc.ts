import { lstat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { clipboard, shell } from 'electron'
import type { WorkspaceTarget } from '../../shared/contracts'
import type { FileAction, FileActionResult } from '../../shared/file-explorer'
import type { ConfigStore } from '../settings/config-store'
import type { AppLifecycle } from '../app/lifecycle'
import type { AppRenderer } from '../app/renderer'
import type { IpcHandler } from '../app/ipc'
import type { WorktreeManager } from '../git/worktrees/manager'
import { FileExplorerService, explorerPath } from './file-explorer'
import { FileExplorerWatches } from './file-explorer-watch'

export function registerFilesIPC(deps: {
  handle: IpcHandler
  config: ConfigStore
  worktrees: WorktreeManager
  lifecycle: AppLifecycle
  renderer: AppRenderer
}): FileExplorerWatches {
  const { handle, config, worktrees, lifecycle, renderer } = deps
  const files = new FileExplorerService(() => config.snapshot().preferences.fileExplorer)
  const fileWatches = new FileExplorerWatches(
    undefined,
    () => config.snapshot().preferences.fileExplorer,
  )
  const assertLifecycle = () => lifecycle.assertAvailable(true)
  handle('files:list', (target: WorkspaceTarget, path: unknown) => {
    assertLifecycle()
    return worktrees.withTerminalTarget(target, (binding) => files.list(binding.cwd, path))
  })
  handle('files:read', (target: WorkspaceTarget, path: unknown) => {
    assertLifecycle()
    return worktrees.withTerminalTarget(target, (binding) => files.read(binding.cwd, path))
  })
  handle(
    'files:action',
    async (
      target: WorkspaceTarget,
      path: unknown,
      action: FileAction,
    ): Promise<FileActionResult> => {
      lifecycle.assertAvailable(action !== 'trash')
      if (!['copy-relative', 'copy-absolute', 'reveal', 'trash'].includes(action))
        throw new Error('文件操作无效。')
      if (action === 'trash') {
        if (!explorerPath(path)) throw new Error('不能删除工作区根目录。')
        const capture = async (cwd: string) => {
          const location = await files.location(cwd, path)
          return { location, info: await lstat(location, { bigint: true }) }
        }

        const before = await worktrees.withTerminalTarget(target, (binding) => capture(binding.cwd))
        const trash = process.platform === 'darwin' ? '废纸篓' : '回收站'
        const item = before.info.isDirectory() ? '此文件夹及其内容' : '此项目'
        if (
          !(await renderer.confirm({
            title: '删除所选项目？',
            description: `将${item}移到系统${trash}。\n\n${before.location}`,
            confirmLabel: `移到${trash}`,
          }))
        )
          return null

        return lifecycle.trackOperation(() =>
          worktrees.withTerminalTarget(target, async (binding) => {
            const current = await capture(binding.cwd)
            if (
              current.location !== before.location ||
              current.info.dev !== before.info.dev ||
              current.info.ino !== before.info.ino ||
              current.info.birthtimeNs !== before.info.birthtimeNs
            )
              throw new Error('确认期间项目已被替换，请刷新后重试。')
            lifecycle.assertAvailable()
            try {
              await shell.trashItem(current.location)
            } catch (cause) {
              throw new Error(
                `无法移到系统${trash}：${cause instanceof Error ? cause.message : String(cause)}`,
              )
            }
            if (!current.info.isDirectory()) return { worktreeProjects: [] }

            const worktreeProjects = new Set<string>()
            for (const record of config.snapshot().worktreeRecords) {
              if (
                [record.path, record.projectPath, record.repoCommonDir].some((directory) => {
                  const child = relative(current.location, directory)
                  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
                })
              )
                worktreeProjects.add(record.projectPath)
            }
            return { worktreeProjects: [...worktreeProjects] }
          }),
        )
      }

      return worktrees.withTerminalTarget(target, async (binding) => {
        const location = await files.location(binding.cwd, path)
        if (action === 'reveal') shell.showItemInFolder(location)
        else await clipboard.writeText(action === 'copy-relative' ? String(path) || '.' : location)
        return { worktreeProjects: [] }
      })
    },
  )
  handle('files:watch', (target: WorkspaceTarget, paths: unknown, id: unknown) => {
    assertLifecycle()
    return fileWatches.start(
      id,
      paths,
      () => worktrees.withTerminalTarget(target, (binding) => binding.cwd),
      (event) => renderer.send('files:changed', { id, event }),
    )
  })
  handle('files:unwatch', (id: unknown) => fileWatches.stop(id))
  return fileWatches
}
