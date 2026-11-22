import { app, nativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { open as openFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  isSystemFileManagerOpener,
  parseArguments,
  workspaceOpenerIconKey,
} from '../../shared/open-with'
import type { WorkspaceOpenerIconInput } from '../../shared/open-with'
import { findExecutable, loginShellEnvironment, shellEnvironment } from './shell'

const MAX_RESOLVED_CACHE = 200
const MISSING_CACHE_TTL_MS = 30_000
const ICON_SIZE_PX = 64
const exec = promisify(execFile)

// Electron's macOS file icon loader returns the generic .app icon, not the bundle icon.
const macIconScript = `
ObjC.import('AppKit')
function run([path]) {
  const icon = $.NSWorkspace.sharedWorkspace.iconForFile(path)
  const bitmap = $.NSBitmapImageRep.imageRepWithData(icon.TIFFRepresentation)
  const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
  return ObjC.unwrap(png.base64EncodedStringWithOptions(0))
}
`

const resolvedIconCache = new Map<string, string>()
const missingIconCache = new Map<string, number>()
const inFlight = new Map<string, Promise<string | undefined>>()
let cachedLoginEnv: Promise<Record<string, string>> | undefined

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() ?? false
}

function macApplicationRoots(): string[] {
  return [
    '/Applications',
    join(homedir(), 'Applications'),
    '/System/Applications',
    '/System/Applications/Utilities',
    '/System/Library/CoreServices',
  ]
}

function extractOuterAppBundle(path: string): string | undefined {
  const match = /^(.*?\.app)(?:\/|$)/i.exec(path)
  return match?.[1]
}

async function findMacAppByName(name: string): Promise<string | undefined> {
  const trimmed = name.trim()
  if (!trimmed) return undefined
  if (isAbsolute(trimmed)) {
    const bundle =
      extractOuterAppBundle(trimmed) || (trimmed.endsWith('.app') ? trimmed : undefined)
    if (bundle && (await isDirectory(bundle))) return bundle
    return undefined
  }
  const bundleName = trimmed.toLowerCase().endsWith('.app') ? trimmed : `${trimmed}.app`
  for (const root of macApplicationRoots()) {
    const candidate = join(root, bundleName)
    if (await isDirectory(candidate)) return candidate
  }
  return undefined
}

function fastShellEnvironment(): Record<string, string> {
  const env = shellEnvironment()
  if (process.platform === 'win32') return env
  return {
    ...env,
    PATH: [env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
      .filter(Boolean)
      .join(':'),
  }
}

function getLoginShellEnvironment(): Promise<Record<string, string>> {
  if (!cachedLoginEnv) {
    cachedLoginEnv = loginShellEnvironment().catch(() => fastShellEnvironment())
  }
  return cachedLoginEnv
}

async function locateExecutable(commands: string[]): Promise<string | undefined> {
  const fastEnv = fastShellEnvironment()
  for (const command of commands) {
    try {
      return await findExecutable(command, fastEnv)
    } catch {
      // Fall back to login shell PATH below.
    }
  }
  if (process.platform !== 'win32' && !commands.every((command) => isAbsolute(command))) {
    const loginEnv = await getLoginShellEnvironment()
    for (const command of commands) {
      try {
        return await findExecutable(command, loginEnv)
      } catch {
        // Command not installed.
      }
    }
  }
  return undefined
}

async function readWrapperHead(filePath: string): Promise<string | undefined> {
  const info = await stat(filePath).catch(() => undefined)
  if (!info?.isFile() || info.size > 64 * 1024) return undefined
  const handle = await openFile(filePath, 'r').catch(() => undefined)
  if (!handle) return undefined
  try {
    const buffer = Buffer.alloc(Math.min(4096, info.size))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const slice = buffer.subarray(0, bytesRead)
    if (slice.includes(0)) return undefined
    return slice.toString('utf8')
  } finally {
    await handle.close()
  }
}

async function resolveDarwinAppBundle(
  opener: WorkspaceOpenerIconInput,
): Promise<string | undefined> {
  if (isSystemFileManagerOpener(opener)) {
    const finder = '/System/Library/CoreServices/Finder.app'
    return (await isDirectory(finder)) ? finder : undefined
  }

  const commandName = basename(opener.command)
  if (opener.command === 'open' || opener.command === '/usr/bin/open') {
    let args: string[] = []
    try {
      args = parseArguments(opener.arguments)
    } catch {
      args = []
    }
    const index = args.indexOf('-a')
    const targetApp = index >= 0 ? args[index + 1] : undefined
    if (targetApp) {
      const resolved = await findMacAppByName(targetApp)
      if (resolved) return resolved
    }
  }

  const directApp = extractOuterAppBundle(opener.command)
  if (directApp && (await isDirectory(directApp))) return directApp

  const commands = commandName === 'zed' ? ['zed', 'zeditor'] : [opener.command]
  const executablePath = await locateExecutable(commands)
  if (executablePath) {
    const canonical = await realpath(executablePath).catch(() => executablePath)
    const resolvedFromPath =
      extractOuterAppBundle(canonical) ?? extractOuterAppBundle(executablePath)
    if (resolvedFromPath && (await isDirectory(resolvedFromPath))) return resolvedFromPath

    const scriptHead = await readWrapperHead(canonical)
    if (scriptHead) {
      const appPathRegex = /\/[^"'\n\r\t`]+?\.app(?=\/|["'\s`]|$)/g
      for (const match of scriptHead.matchAll(appPathRegex)) {
        const candidate = extractOuterAppBundle(match[0])
        if (candidate && (await isDirectory(candidate))) return candidate
      }
      const openAppMatch = /open\s+(?:-[a-zA-Z]+\s+)*-a\s+(?:"([^"]+)"|'([^']+)'|([^\s"'`]+))/.exec(
        scriptHead,
      )
      const targetName = openAppMatch?.[1] || openAppMatch?.[2] || openAppMatch?.[3]
      if (targetName) {
        const candidate = await findMacAppByName(targetName)
        if (candidate) return candidate
      }
    }
  }

  if (commandName === 'code') {
    return findMacAppByName('Visual Studio Code.app')
  }
  if (commandName === 'zed' || commandName === 'zeditor') {
    return findMacAppByName('Zed.app')
  }
  return undefined
}

async function resolveWindowsExecutable(
  opener: WorkspaceOpenerIconInput,
): Promise<string | undefined> {
  if (isSystemFileManagerOpener(opener)) {
    const explorer = join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
    return (await isFile(explorer)) ? explorer : undefined
  }

  let candidate = await locateExecutable([opener.command])
  if (!candidate && basename(opener.command).toLowerCase() === 'code') {
    for (const root of [
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
      process.env.ProgramFiles,
    ]) {
      if (!root) continue
      const vsCodeExe = join(root, 'Microsoft VS Code', 'Code.exe')
      if (await isFile(vsCodeExe)) {
        candidate = vsCodeExe
        break
      }
    }
  }
  if (!candidate) return undefined
  if (/\.exe$/i.test(candidate)) return candidate

  if (/\.(?:cmd|bat)$/i.test(candidate)) {
    const dir = dirname(candidate)
    if (basename(candidate).toLowerCase() === 'code.cmd') {
      const vsCodeExe = resolve(dir, '..', 'Code.exe')
      if (await isFile(vsCodeExe)) return vsCodeExe
    }
    const scriptHead = await readWrapperHead(candidate)
    if (scriptHead) {
      const exeMatch = /"%~dp0([^"\r\n]+\.exe)"/i.exec(scriptHead)
      if (exeMatch?.[1]) {
        const resolvedExe = resolve(dir, exeMatch[1])
        if (await isFile(resolvedExe)) return resolvedExe
      }
    }
  }
  return undefined
}

async function resolveIconTarget(opener: WorkspaceOpenerIconInput): Promise<string | undefined> {
  if (process.platform === 'darwin') return resolveDarwinAppBundle(opener)
  if (process.platform === 'win32') return resolveWindowsExecutable(opener)
  return undefined
}

async function readMacIcon(path: string): Promise<Electron.NativeImage> {
  const { stdout } = await exec(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', macIconScript, '--', path],
    { timeout: 5_000, maxBuffer: 8 * 1024 * 1024 },
  )
  return nativeImage.createFromBuffer(Buffer.from(stdout.trim(), 'base64'))
}

async function extractIconDataUrl(opener: WorkspaceOpenerIconInput): Promise<string | undefined> {
  const targetPath = await resolveIconTarget(opener)
  if (!targetPath) return undefined
  try {
    const image =
      process.platform === 'darwin'
        ? await readMacIcon(targetPath)
        : await app.getFileIcon(targetPath, { size: 'large' })
    if (image.isEmpty()) return undefined
    const { width, height } = image.getSize()
    const normalized =
      width > ICON_SIZE_PX || height > ICON_SIZE_PX
        ? image.resize({ width: ICON_SIZE_PX, height: ICON_SIZE_PX, quality: 'best' })
        : image
    return normalized.toDataURL()
  } catch {
    return undefined
  }
}

function setResolvedCache(key: string, dataUrl: string): void {
  if (resolvedIconCache.size >= MAX_RESOLVED_CACHE && !resolvedIconCache.has(key)) {
    const oldest = resolvedIconCache.keys().next().value
    if (oldest !== undefined) resolvedIconCache.delete(oldest)
  }
  resolvedIconCache.set(key, dataUrl)
  missingIconCache.delete(key)
}

async function resolveOneIcon(opener: WorkspaceOpenerIconInput): Promise<string | undefined> {
  const key = workspaceOpenerIconKey(opener)
  const cached = resolvedIconCache.get(key)
  if (cached) return cached

  const missedAt = missingIconCache.get(key)
  if (missedAt !== undefined) {
    if (Date.now() - missedAt < MISSING_CACHE_TTL_MS) return undefined
    missingIconCache.delete(key)
  }

  let task = inFlight.get(key)
  if (!task) {
    task = extractIconDataUrl(opener)
      .then((dataUrl) => {
        if (dataUrl) setResolvedCache(key, dataUrl)
        else missingIconCache.set(key, Date.now())
        return dataUrl
      })
      .finally(() => {
        inFlight.delete(key)
      })
    inFlight.set(key, task)
  }
  return task
}

export async function getWorkspaceOpenerIcons(
  openers: readonly WorkspaceOpenerIconInput[],
): Promise<Record<string, string>> {
  const unique = new Map<string, WorkspaceOpenerIconInput>()
  for (const opener of openers) {
    const key = workspaceOpenerIconKey(opener)
    if (!unique.has(key)) unique.set(key, opener)
  }
  const entries = await Promise.all(
    [...unique.entries()].map(
      async ([key, opener]) => [key, await resolveOneIcon(opener)] as const,
    ),
  )
  const result: Record<string, string> = {}
  for (const [key, dataUrl] of entries) {
    if (dataUrl) result[key] = dataUrl
  }
  return result
}
