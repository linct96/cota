import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { writePrivate } from '../accounts/files'
import { daemonDataDirectory } from '../app/paths'
import { isWindows } from '../system/platform'
import { HOST_BUILD_ID } from './host-protocol'

// Electron's patched fs sees app.asar as a virtual directory, not the bundle file on disk.
const { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm } =
  (process.getBuiltinModule('original-fs') as { promises: typeof fs } | undefined)?.promises ?? fs

export type HostBuild = { id: string; command: string; entry: string }

const buildRoot = (userData: string) => join(daemonDataDirectory(userData), 'builds')

function runtimePaths(directory: string) {
  const bundle = join(directory, isWindows ? 'runtime' : 'Cota.app')
  return {
    bundle,
    // NSIS can fall back to stopping by image name rather than install path.
    command: join(bundle, isWindows ? 'Cota-Terminal-Host.exe' : 'Contents/MacOS/Cota'),
    archive: join(bundle, isWindows ? 'resources/app.asar' : 'Contents/Resources/app.asar'),
  }
}

export function packagedHostPaths(userData: string, id: string): HostBuild {
  const { command, archive } = runtimePaths(join(buildRoot(userData), id))
  return { id, command, entry: join(archive, 'out/main/host.js') }
}

type ArchiveEntry = {
  files?: Record<string, ArchiveEntry | undefined>
  integrity?: { hash?: string }
}

async function archiveBuildId(path: string, electron: string): Promise<string> {
  const file = await open(path, 'r')
  try {
    const prefix = Buffer.alloc(16)
    if ((await file.read(prefix, 0, 16, 0)).bytesRead !== 16)
      throw new Error('Terminal Host 安装包头无效。')
    const size = prefix.readUInt32LE(12)
    if (!size || size > 32 * 1024 * 1024) throw new Error('Terminal Host 安装包索引无效。')
    const header = Buffer.alloc(size)
    if ((await file.read(header, 0, size, 16)).bytesRead !== size)
      throw new Error('Terminal Host 安装包索引不完整。')
    const index = JSON.parse(header.toString('utf8')) as ArchiveEntry
    const main = index.files?.out?.files?.main?.files
    if (!main?.['host.js']) throw new Error('Terminal Host 安装包缺少启动入口。')
    const hash = createHash('sha256').update(`${process.platform}:${process.arch}:${electron}:`)
    const add = (name: string, entry: ArchiveEntry | undefined) => {
      if (entry?.files) {
        for (const child of Object.keys(entry.files).sort())
          add(`${name}/${child}`, entry.files[child])
      } else {
        if (!entry?.integrity?.hash) throw new Error(`Terminal Host 安装包缺少文件校验：${name}`)
        hash.update(JSON.stringify([name, entry.integrity.hash]))
      }
    }
    // Keep shared chunks, hooks and external dependencies in the identity, not renderer assets.
    for (const name of Object.keys(main).sort()) if (name !== 'index.js') add(name, main[name])
    const dependencies = index.files?.node_modules
    if (!dependencies) throw new Error('Terminal Host 安装包缺少运行依赖。')
    add('node_modules', dependencies)
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}

async function hasRuntime(directory: string): Promise<boolean> {
  const { bundle, command, archive } = runtimePaths(directory)
  try {
    return (
      (await lstat(directory)).isDirectory() &&
      (await lstat(bundle)).isDirectory() &&
      (await lstat(command)).isFile() &&
      (await lstat(archive)).isFile() &&
      (await lstat(join(`${archive}.unpacked`, 'out/main/host.js'))).isFile()
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

export function packagedHostBuilds(
  userData: string,
  archive: string,
  executable: string,
  electron: string,
) {
  const root = buildRoot(userData)
  const lastGoodPath = join(root, 'last-good')
  const source = isWindows ? dirname(executable) : dirname(dirname(dirname(executable)))
  let current: Promise<string> | undefined
  const currentId = () => (current ??= archiveBuildId(archive, electron))
  const existing = async (id: string | undefined) =>
    id && HOST_BUILD_ID.test(id) && (await hasRuntime(join(root, id)))
      ? packagedHostPaths(userData, id)
      : undefined

  return {
    currentId,
    async prepare(): Promise<HostBuild> {
      const id = await currentId()
      const prepared = await existing(id)
      if (prepared) return prepared
      await mkdir(root, { recursive: true, mode: 0o700 })
      const staging = await mkdtemp(join(root, '.staging-'))
      try {
        const paths = runtimePaths(staging)
        // shortcut: keep the entire runtime closure until a smaller standalone Host is shipped.
        if (process.platform === 'darwin')
          await promisify(execFile)('/bin/cp', ['-cRP', source, paths.bundle])
        else {
          await cp(source, paths.bundle, { recursive: true, verbatimSymlinks: true })
          await rename(join(paths.bundle, basename(executable)), paths.command)
        }
        if (!(await hasRuntime(staging)) || (await archiveBuildId(paths.archive, electron)) !== id)
          throw new Error('Terminal Host 安装包在复制期间变化或不完整。')
        try {
          await rename(staging, join(root, id))
        } catch (error) {
          if (!(await existing(id))) throw error
        }
        return packagedHostPaths(userData, id)
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    },
    existing,
    async lastGood(): Promise<HostBuild | undefined> {
      try {
        return await existing((await readFile(lastGoodPath, 'utf8')).trim())
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    },
    async remember(build: HostBuild, previous?: HostBuild): Promise<void> {
      await writePrivate(lastGoodPath, build.id)
      for (const name of await readdir(root)) {
        if (name.startsWith('.retired-')) {
          await rm(join(root, name), { recursive: true, force: true })
        } else if (HOST_BUILD_ID.test(name) && name !== build.id && name !== previous?.id) {
          // Publish the removal before deleting files, so an interruption cannot leave a half-build.
          const retired = join(root, `.retired-${randomUUID()}`)
          await rename(join(root, name), retired)
          await rm(retired, { recursive: true, force: true })
        }
      }
    },
  }
}

export type HostBuildStore = ReturnType<typeof packagedHostBuilds>
