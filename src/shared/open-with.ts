import type { Preferences, WorkspaceOpener } from './contracts'

export type WorkspaceOpenerIconInput = Pick<WorkspaceOpener, 'id' | 'command' | 'arguments'>

export function isSystemFileManagerOpener(
  opener: Pick<WorkspaceOpener, 'id' | 'command'>,
): boolean {
  const executable = opener.command
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.(exe|cmd|bat)$/i, '')
  return opener.id === 'system-file-manager' || (opener.id === 'finder' && executable === 'open')
}

export function workspaceOpenerIconKey(opener: WorkspaceOpenerIconInput): string {
  return isSystemFileManagerOpener(opener)
    ? 'system-file-manager'
    : `${opener.command}\0${opener.arguments}`
}

export const PRESET_OPENERS: WorkspaceOpener[] = [
  { id: 'vscode', name: 'VS Code', command: 'code', arguments: '{path}' },
  { id: 'zed', name: 'Zed', command: 'zed', arguments: '{path}' },
  { id: 'winc', name: 'Winc', command: 'winc', arguments: '{path}' },
]

export const MAC_OPENER_APPS = new Map([
  ['code', 'Visual Studio Code.app'],
  ['zed', 'Zed.app'],
  ['winc', 'winc.app'],
])

export function withSystemFileManager(
  openers: WorkspaceOpener[],
  platform: string,
): WorkspaceOpener[] {
  return [
    ...openers.filter((opener) => opener.id !== 'system-file-manager'),
    {
      id: 'system-file-manager',
      name: platform === 'darwin' ? '访达' : platform === 'win32' ? '资源管理器' : '文件管理器',
      command:
        platform === 'darwin' ? '/usr/bin/open' : platform === 'win32' ? 'explorer' : 'xdg-open',
      arguments: '{path}',
    },
  ]
}

export function preferredWorkspaceOpener(state: {
  preferences: Preferences
  workspaceOpeners: WorkspaceOpener[]
}): WorkspaceOpener | undefined {
  return (
    state.workspaceOpeners.find((entry) => entry.id === state.preferences.preferredOpenerId) ||
    state.workspaceOpeners[0]
  )
}

// Parse arguments without evaluating shell expansions, substitutions, or operators.
export function parseArguments(value: string): string[] {
  const args: string[] = []
  let argument = ''
  let quote = ''
  let started = false
  for (let index = 0; index < value.length; index++) {
    const char = value[index]
    if (char === '\\' && quote !== "'") {
      const next = value.at(index + 1)
      if (next === undefined) throw new Error('启动参数不能以未转义的反斜杠结尾。')
      if (!quote || ['"', '\\', '$', '`'].includes(next)) {
        argument += next
        index++
      } else argument += char
      started = true
    } else if (quote) {
      if (char === quote) quote = ''
      else argument += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started) args.push(argument)
      argument = ''
      started = false
    } else {
      argument += char
      started = true
    }
  }
  if (quote) throw new Error('启动参数中的引号未闭合。')
  if (started) args.push(argument)
  return args
}
