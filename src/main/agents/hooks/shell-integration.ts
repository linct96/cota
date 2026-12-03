import { access, mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { inspectAgentHook } from './managed'
import { isWindows } from '../../system/platform'
import { shellActivityScripts } from '../../terminal/shell-activity'

export const codexShellFunction = `
if ! alias codex >/dev/null 2>&1 && ! typeset -f codex >/dev/null 2>&1; then
  function codex {
    local __cota_arg __cota_isolate=1 __cota_program=codex
    for __cota_arg in "$@"; do
      case "$__cota_arg" in agents|queue|--no-daemon|--remote|--remote=*) __cota_isolate=0 ;; esac
    done
    if [[ "$__cota_isolate" = 1 ]]; then
      case "$(command "$__cota_program" --help 2>/dev/null </dev/null)" in
        *--no-daemon*) set -- --no-daemon "$@" ;;
      esac
    fi
    command "$__cota_program" "$@"
  }
fi
`

const fishCodexShellFunction = `
set -l __cota_codex_type (type -t codex 2>/dev/null)
if test "$__cota_codex_type" = file
  function codex
    set -l __cota_isolate 1
    for __cota_arg in $argv
      switch "$__cota_arg"
        case agents queue --no-daemon --remote '--remote=*'
          set __cota_isolate 0
      end
    end
    if test "$__cota_isolate" = 1; and command codex --help 2>/dev/null </dev/null | string match -q -- '*--no-daemon*'
      set argv --no-daemon $argv
    end
    command codex $argv
  end
end
set -e __cota_codex_type
`

const shellStartupCommand = `
if [[ -n "\${COTA_STARTUP_COMMAND-}" ]]; then
  __cota_startup_command="$COTA_STARTUP_COMMAND"
  unset COTA_STARTUP_COMMAND
  printf '%s\\n' "$__cota_startup_command"
  if [[ -n "\${COTA_SHELL_ACTIVITY-}" ]]; then __cota_activity C; fi
  eval "$__cota_startup_command"
  __cota_exit_status=$?
  if [[ "\${COTA_SERVICE-}" = 1 ]]; then exit $__cota_exit_status; fi
  if [[ -n "\${COTA_SHELL_ACTIVITY-}" ]]; then __cota_activity D; fi
  unset __cota_startup_command __cota_exit_status
fi
`

// Defer history until Bash loads HISTFILE, but keep foreground jobs out of PROMPT_COMMAND.
const bashStartupCommand = `
if [[ "\${COTA_SERVICE-}" != 1 && -t 0 ]]; then
  __cota_startup_history="$COTA_STARTUP_COMMAND"
  __cota_record_startup_command() {
    if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == 'declare -a '* ]]; then
      local __cota_hook
      local -a __cota_hooks=()
      for __cota_hook in "\${PROMPT_COMMAND[@]}"; do
        [[ "$__cota_hook" == __cota_record_startup_command ]] || __cota_hooks+=("$__cota_hook")
      done
      PROMPT_COMMAND=("\${__cota_hooks[@]}")
    else
      PROMPT_COMMAND="\${PROMPT_COMMAND%__cota_record_startup_command}"
    fi
    unset -f __cota_record_startup_command
    builtin history -s "$__cota_startup_history" 2>/dev/null || true
    unset __cota_startup_history
  }
  if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == 'declare -a '* ]]; then
    PROMPT_COMMAND+=(__cota_record_startup_command)
  else
    PROMPT_COMMAND="\${PROMPT_COMMAND:+$PROMPT_COMMAND$'\\n'}__cota_record_startup_command"
  fi
fi
${shellStartupCommand}
`

const zshStartupCommand = `
if [[ "\${COTA_SERVICE-}" = 1 || ! -o zle || ! -t 0 ]]; then
${shellStartupCommand}
else
  if [[ "\${widgets[zle-line-init]-}" != user:__cota_startup_line_init ]]; then
    __cota_previous_line_init=""
    if [[ "\${widgets[zle-line-init]-}" == user:* ]]; then
      __cota_previous_line_init="\${widgets[zle-line-init]#user:}"
    fi
  fi
  __cota_startup_line_init() {
    if [[ -n "$__cota_previous_line_init" ]]; then
      "$__cota_previous_line_init" "$@"
    fi
    if (( \${+COTA_STARTUP_COMMAND} )); then
      BUFFER="$COTA_STARTUP_COMMAND"
      CURSOR=\${#BUFFER}
      unset COTA_STARTUP_COMMAND
      zle accept-line
    fi
  }
  zle -N zle-line-init __cota_startup_line_init
fi
`

const fishStartupInput = `
function __cota_startup_ready --on-event fish_prompt
  functions --erase __cota_startup_ready
  printf '\\033]133;A;Cota=%s;Shell=%s\\007' "$COTA_SHELL_ACTIVITY" $fish_pid
end
`

const fishStartupCommand = `
if set -q COTA_STARTUP_COMMAND
  set -l __cota_startup_command "$COTA_STARTUP_COMMAND"
  set -e COTA_STARTUP_COMMAND
  printf '%s\\n' "$__cota_startup_command"
  if set -q COTA_SHELL_ACTIVITY; __cota_activity C; end
  eval "$__cota_startup_command"
  set -l __cota_exit_status $status
  if test "$COTA_SERVICE" = 1; exit $__cota_exit_status; end
  if set -q COTA_SHELL_ACTIVITY; __cota_activity D; end
end
`

const powershellStartupCommand = `
$cotaStartupCommand = $env:COTA_STARTUP_COMMAND
Remove-Item Env:COTA_STARTUP_COMMAND
Write-Host $cotaStartupCommand
if ($env:COTA_SHELL_ACTIVITY) { __cota_activity C }
if ($env:COTA_SERVICE -eq '1') {
  $global:LASTEXITCODE = 0
  try {
    Invoke-Expression $cotaStartupCommand
    $cotaSucceeded = $?
    if (-not $cotaSucceeded -and $LASTEXITCODE -eq 0) { exit 1 }
    exit $LASTEXITCODE
  } catch { Write-Error $_; exit 1 }
} else {
  try { Invoke-Expression $cotaStartupCommand }
  finally { if ($env:COTA_SHELL_ACTIVITY) { __cota_activity D } }
}
Remove-Variable cotaStartupCommand -ErrorAction SilentlyContinue
`

const preparations = new Map<string, Promise<void>>()
// Only Cota's private runtime files are written here, never the user's shell or CLI configuration.
export async function prepareAgentShell(
  shell: string,
  env: Record<string, string>,
  runtime: string,
  startupCommand?: string,
): Promise<string[] | undefined> {
  const name = basename(shell)
  const codex = (await inspectAgentHook('codex', env)).state === 'installed'
  if (startupCommand !== undefined && (name !== 'fish' || env.COTA_SERVICE === '1'))
    env.COTA_STARTUP_COMMAND = startupCommand
  if (isWindows) {
    if (!/^(?:pwsh|powershell)\.exe$/i.test(name)) {
      if (startupCommand !== undefined)
        throw new Error('快捷命令需要使用 PowerShell、Bash、Zsh 或 Fish。')
      return
    }
    if (!codex && startupCommand === undefined && !env.COTA_SHELL_ACTIVITY) return
    const codexFunction = `
$cotaCommand = Get-Command codex -ErrorAction SilentlyContinue
if ($cotaCommand -and $cotaCommand.CommandType -eq 'Application') {
  function global:codex {
    $cotaApplication = Get-Command codex -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $cotaArguments = @($args)
    if (-not ($cotaArguments | Where-Object { $_ -in @('agents', 'queue', '--no-daemon', '--remote') -or $_ -like '--remote=*' })) {
      $cotaHelp = & $cotaApplication.Source --help 2>$null | Out-String
      if ($cotaHelp.Contains('--no-daemon')) { $cotaArguments = @('--no-daemon') + $cotaArguments }
    }
    & $cotaApplication.Source @cotaArguments
  }
}
Remove-Variable cotaCommand -ErrorAction SilentlyContinue
`
    const script =
      (codex ? codexFunction : '') +
      (env.COTA_SHELL_ACTIVITY ? shellActivityScripts.powershell : '') +
      (startupCommand === undefined ? '' : powershellStartupCommand)
    return [
      '-NoLogo',
      '-NoExit',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ]
  }
  if (!['zsh', 'bash', 'fish'].includes(name)) {
    if (startupCommand !== undefined)
      throw new Error('快捷命令需要使用 PowerShell、Bash、Zsh 或 Fish。')
    return
  }
  if (!codex && startupCommand === undefined && !env.COTA_SHELL_ACTIVITY) return
  const activity = env.COTA_SHELL_ACTIVITY
    ? shellActivityScripts[name as 'bash' | 'zsh' | 'fish']
    : ''
  // Native startup scripts run commands after user initialization, without racing PTY input.
  const startup =
    startupCommand === undefined ? '' : name === 'zsh' ? zshStartupCommand : bashStartupCommand
  if (name === 'fish')
    return [
      '-il',
      '-C',
      (codex ? fishCodexShellFunction : '') +
        activity +
        (startupCommand === undefined
          ? ''
          : env.COTA_SERVICE === '1'
            ? fishStartupCommand
            : fishStartupInput),
    ]

  const directory = join(
    runtime,
    `shell-${name}${codex ? '-codex' : ''}${startupCommand === undefined ? '' : '-command'}${activity ? '-activity' : ''}`,
  )
  const files = name === 'bash' ? ['rcfile'] : ['.zshenv', '.zprofile', '.zshrc', '.zlogin']
  let preparation = preparations.get(directory)
  if (preparation) {
    await preparation
    // A live Host can outlast the temp files it generated.
    const intact = await Promise.all(files.map((file) => access(join(directory, file)))).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return false
      },
    )
    if (!intact) {
      if (preparations.get(directory) === preparation) preparations.delete(directory)
      preparation = preparations.get(directory)
    }
  }
  if (!preparation) {
    preparation = (async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      if (name === 'bash') {
        await writeFile(
          join(directory, 'rcfile'),
          `
# --rcfile replaces login startup; preserve its profile order without sourcing .bashrc twice.
if [[ -r /etc/profile ]]; then source /etc/profile; fi
for __cota_profile in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
  if [[ -r "$__cota_profile" ]]; then
    source "$__cota_profile"
    break
  fi
done
unset __cota_profile
${codex ? codexShellFunction : ''}
${activity}
${startup}`,
          { mode: 0o600 },
        )
        return
      }
      for (const file of files) {
        const source = `export ZDOTDIR="$COTA_SHELL_SOURCE"
if [[ -r "$COTA_SHELL_SOURCE/${file}" ]]; then
  source "$COTA_SHELL_SOURCE/${file}"
fi
export COTA_SHELL_SOURCE="\${ZDOTDIR:-$HOME}"
export ZDOTDIR="$COTA_SHELL_WRAPPER"
${codex && (file === '.zshrc' || file === '.zlogin') ? codexShellFunction : ''}
${file === '.zlogin' ? 'export ZDOTDIR="$COTA_SHELL_SOURCE"\n' + activity + startup : ''}`
        await writeFile(join(directory, file), source, { mode: 0o600 })
      }
    })().catch((error) => {
      preparations.delete(directory)
      throw error
    })
    preparations.set(directory, preparation)
  }
  await preparation
  if (name === 'bash') return ['--rcfile', join(directory, 'rcfile'), '-i']
  env.COTA_SHELL_SOURCE = env.ZDOTDIR || env.HOME || homedir()
  env.COTA_SHELL_WRAPPER = directory
  env.ZDOTDIR = directory
  return ['-il']
}
