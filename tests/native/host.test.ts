import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Terminal } from '@xterm/headless'
import { expect, it, vi } from 'vitest'
import { HostClient, connectTerminalHost, hostDirectory } from '../../src/main/host/host-client'
import { packagedHostBuilds } from '../../src/main/host/host-build'
import { HOST_PROTOCOL } from '../../src/main/host/host-protocol'
import { hostEndpoint, isWindows, powershell } from '../../src/main/system/platform'
import { stopProcessTree } from '../../src/main/system/process-tree'

const require = createRequire(import.meta.url)
const run = promisify(execFile)
const packaged = process.env.COTA_TEST_PACKAGED === '1'
const root = resolve(import.meta.dirname, '../..')
const poll = { timeout: isWindows ? 60_000 : 15_000, interval: 100 }

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    return false
  }
}

it(`reconnects a ${packaged ? 'packaged' : 'built'} Host without replacing its shell or losing output`, async ({
  onTestFinished,
  signal,
}) => {
  if (!packaged) {
    const cli = join(dirname(require.resolve('electron-vite/package.json')), 'bin/electron-vite.js')
    const build = await run(process.execPath, [cli, 'build'], {
      cwd: root,
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
      signal,
    })
    console.info(build.stdout.trim())
  }
  const bundle = join(
    root,
    isWindows ? 'release/win-unpacked' : 'release/mac-arm64/Cota.app/Contents',
  )
  const runtime: string = packaged
    ? join(bundle, isWindows ? 'Cota.exe' : 'MacOS/Cota')
    : require('electron')
  const entry = packaged
    ? join(
        bundle,
        isWindows ? 'resources/app.asar/out/main/host.js' : 'Resources/app.asar/out/main/host.js',
      )
    : join(root, 'out/main/host.js')
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'chs-')))
  const token = randomBytes(32).toString('hex')
  const clients: HostClient[] = []
  const stalledAttachments = new Set<string>()
  const detachedViews = new Map<string, string>()
  // Cleanup is registered before launch and must also handle a failed launch.
  let hostPid: number | undefined = undefined

  async function open() {
    const socket = connect(hostEndpoint(directory, 'host'))
    socket.setTimeout(15_000, () => socket.destroy(new Error('Host request timed out')))
    let output = ''
    const client = new HostClient(socket, (event) => {
      if (event.type === 'error' && event.viewDetached)
        detachedViews.set(event.id, event.attachmentId)
      if (event.type !== 'data') return
      output += event.data
      if (stalledAttachments.has(event.attachmentId)) return
      void client
        .request('acknowledge', [event.id, event.attachmentId, event.data.length])
        .catch(() => {})
    })
    clients.push(client)
    try {
      await once(socket, 'connect')
      await client.request('hello', [token, HOST_PROTOCOL])
      return {
        client,
        socket,
        get output() {
          return output
        },
      }
    } catch (error) {
      client.disconnect()
      throw error
    }
  }

  onTestFinished(
    async () => {
      try {
        const pid = hostPid
        if (pid && alive(pid)) {
          try {
            const { client } = await open()
            await client.request('shutdown', [])
            await expect.poll(() => alive(pid), poll).toBe(false)
          } catch {
            if (alive(pid)) {
              const { stdout } = isWindows
                ? await run(
                    powershell,
                    [
                      '-NoProfile',
                      '-NonInteractive',
                      '-Command',
                      `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`,
                    ],
                    { windowsHide: true, timeout: 5000 },
                  )
                : await run('/bin/ps', ['-p', String(pid), '-o', 'command='], { timeout: 2000 })
              const commands = [
                `${runtime} ${entry}`,
                `"${runtime}" ${entry}`,
                `${runtime} "${entry}"`,
                `"${runtime}" "${entry}"`,
              ]
              expect(
                isWindows ? commands.map((command) => command.toLowerCase()) : commands,
                'refuse to stop an unknown Host',
              ).toContain(isWindows ? stdout.trim().toLowerCase() : stdout.trim())
              await stopProcessTree(pid)
            }
          }
          await expect.poll(() => alive(pid), poll).toBe(false)
        }
      } finally {
        for (const client of clients) client.disconnect()
      }
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    },
    isWindows ? 90_000 : 35_000,
  )

  // The short-lived owner exits before any client connects, proving the Host outlives it.
  const launcher = await run(
    process.execPath,
    [
      '-e',
      `
const { spawn } = require('node:child_process')
const child = spawn(process.argv[1], [process.argv[2]], {
  detached: true, windowsHide: true, stdio: 'ignore', env: process.env,
})
child.once('error', (error) => { console.error(error); process.exitCode = 1 })
child.once('spawn', () => { console.log(child.pid); child.unref() })
`,
      runtime,
      entry,
    ],
    {
      timeout: 10_000,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        COTA_HOST_DIRECTORY: directory,
        COTA_HOST_TOKEN: token,
        HOME: directory,
        USERPROFILE: directory,
        XDG_CONFIG_HOME: join(directory, 'config'),
        XDG_DATA_HOME: join(directory, 'data'),
        CODEX_HOME: join(directory, '.codex'),
        CLAUDE_CONFIG_DIR: join(directory, '.claude'),
        PI_CODING_AGENT_DIR: join(directory, '.pi', 'agent'),
        GROK_HOME: join(directory, '.grok'),
      },
    },
  )
  const pid = Number(launcher.stdout.trim())
  expect(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid).toBe(true)
  hostPid = pid
  expect(alive(pid)).toBe(true)
  const first = await vi.waitUntil(async () => {
    signal.throwIfAborted()
    try {
      return await open()
    } catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code || ''))
        throw error
      return false
    }
  }, poll)
  const cwd = join(directory, '工作区 smoke')
  await mkdir(cwd)
  const options = {
    id: randomUUID(),
    workspaceId: randomUUID(),
    projectPath: cwd,
    cwd,
    workspaceKind: 'local' as const,
    cols: 91,
    rows: 31,
  }
  const preferences = {
    shellPath: isWindows ? null : '/bin/bash',
    scrollback: 1000,
  }
  await first.client.request('create', [options, preferences])
  const original = await first.client.request('attach', [
    { ...options, attachmentId: randomUUID() },
  ])
  expect(original.cols).toBe(91)
  expect(original.rows).toBe(31)
  await first.client.request('write', [
    options.id,
    isWindows
      ? "[Console]::WriteLine($PWD.Path); [Console]::WriteLine([Console]::WindowHeight.ToString()+' '+[Console]::WindowWidth); [Console]::WriteLine('COTA_SHELL_PID='+$PID)\r"
      : 'pwd; stty size; printf \'\\nCOTA_SHELL_PID=%s\\n\' "$$"\r',
  ])
  await expect.poll(() => first.output, poll).toMatch(/COTA_SHELL_PID=(\d+)/)
  expect(first.output).toContain(cwd)
  expect(first.output).toMatch(/31\s+91/)
  const shellPid = Number(/COTA_SHELL_PID=(\d+)/.exec(first.output)![1])
  const startSlowView = 'view-start'
  // Keep PowerShell in one command so reattachment doesn't race Ctrl+C resetting its prompt.
  await first.client.request('write', [
    options.id,
    isWindows
      ? "[Console]::Write(([char]27)+'[?1049h'+([char]27)+'[2J'+([char]27)+'[4;9H'+'COTA_TUI_'+'ACTIVE'); " +
        `while (-not (Test-Path -LiteralPath '${startSlowView}')) { Start-Sleep -Milliseconds 50 }; ` +
        "[Console]::Write(([char]27)+'[?1049l'); for ($i=0; $i -lt 16000; $i++) { [Console]::WriteLine('slow view '+$i) }; " +
        "Set-Content -LiteralPath 'view-completed.pid' -Value $PID -Encoding ascii; [Console]::WriteLine('COTA_DONE_PID='+$PID)\r"
      : "printf '\\033[?1049h\\033[2J\\033[4;9HCOTA_TUI_ACTIVE'\r",
  ])
  await expect
    .poll(() => first.output, poll)
    .toContain(isWindows ? 'COTA_TUI_ACTIVE' : '\x1b[4;9HCOTA_TUI_ACTIVE')
  const connectionEvent = vi.fn()
  const connectAgain = vi.fn(async () => {
    const socket = connect(hostEndpoint(directory, 'host'))
    await once(socket, 'connect')
    return socket
  })
  first.client.enableRecovery({
    open: connectAgain,
    token,
    notify: connectionEvent,
    log: vi.fn(),
  })
  await first.client.resume()
  expect(connectionEvent).toHaveBeenLastCalledWith('resumed')
  expect(connectAgain).not.toHaveBeenCalled()
  first.socket.destroy()
  await expect.poll(() => connectionEvent.mock.lastCall?.[0], poll).toBe('connected')
  expect(connectAgain).toHaveBeenCalledOnce()
  expect(alive(pid)).toBe(true)
  const second = first
  expect((await second.client.request('list', []))[0].id).toBe(options.id)
  const attachmentId = randomUUID()
  const restored = await second.client.request('attach', [{ ...options, attachmentId }])
  const terminal = new Terminal({
    cols: restored.cols,
    rows: restored.rows,
    allowProposedApi: true,
  })
  try {
    await new Promise<void>((complete) => terminal.write(restored.snapshot, complete))
    expect(terminal.buffer.active.type).toBe('alternate')
    expect(terminal.buffer.active.getLine(3)!.translateToString()).toContain('COTA_TUI_ACTIVE')
  } finally {
    terminal.dispose()
  }
  const cleanup = { ...options, id: randomUUID() }
  await second.client.request('create', [cleanup, preferences])
  await second.client.request('attach', [{ ...cleanup, attachmentId: randomUUID() }])
  const generation = second.client.connectionGeneration
  stalledAttachments.add(attachmentId)
  if (isWindows) {
    await writeFile(join(cwd, startSlowView), '')
  } else {
    await second.client.request('write', [
      options.id,
      "printf '\\033[?1049l'; for ((i=0;i<16000;i++)); do printf 'slow view %05d\\n' \"$i\"; done; printf '%s\\n' \"$$\" > view-completed.pid; printf '\\nCOTA_DONE_PID=%s\\n' \"$$\"\r",
    ])
  }
  await expect.poll(() => second.output, poll).toMatch(/slow view 0*42\b/)
  const completion = join(cwd, 'view-completed.pid')
  await expect(readFile(completion)).rejects.toMatchObject({ code: 'ENOENT' })
  await second.client.request('write', [
    cleanup.id,
    isWindows ? "[Console]::WriteLine('COTA_IDLE'+'_SHELL')\r" : "printf 'COTA_IDLE_%s\\n' SHELL\r",
  ])
  await expect.poll(() => second.output, poll).toContain('COTA_IDLE_SHELL')
  expect(detachedViews.has(options.id)).toBe(false)
  await expect.poll(() => detachedViews.get(options.id), poll).toBe(attachmentId)
  expect(detachedViews.has(cleanup.id)).toBe(false)
  expect(second.client.connectionGeneration).toBe(generation)
  expect(connectAgain).toHaveBeenCalledOnce()
  expect(alive(shellPid)).toBe(true)
  // Verify the original process resumed without waiting for any attach request.
  await vi.waitFor(
    async () => expect((await readFile(completion, 'utf8')).trim()).toBe(`${shellPid}`),
    poll,
  )

  const reattached = await second.client.request('attach', [
    { ...options, attachmentId: randomUUID() },
  ])
  expect(reattached.exited).toBe(false)
  await second.client.request('write', [options.id, 'exit 7\r'])
  await expect
    .poll(
      async () =>
        (await second.client.request('list', [])).find(({ id }) => id === options.id)?.exited,
      poll,
    )
    .toBe(true)
  const final = await second.client.request('attach', [{ ...options, attachmentId: randomUUID() }])
  expect(final.exitCode).toBe(7)
  expect(final.snapshot).toContain(`COTA_DONE_PID=${shellPid}`)
  await expect
    .poll(() => second.client.request('needsCloseConfirmation', [cleanup.id]), poll)
    .toBe(false)
  await second.client.request('write', [
    cleanup.id,
    isWindows ? 'ping.exe -t 127.0.0.1\r' : '/bin/sleep 120\r',
  ])
  await expect
    .poll(() => second.client.request('needsCloseConfirmation', [cleanup.id]), poll)
    .toBe(true)
  await second.client.request('close', [cleanup.id])
  expect(
    (await second.client.request('list', [])).some((session) => session.id === cleanup.id),
  ).toBe(false)
  await second.client.request('shutdown', [])
  second.client.disconnect()
  await expect.poll(() => alive(pid), poll).toBe(false)
  expect(alive(shellPid)).toBe(false)
}, 185_000)

it.runIf(packaged).for(isWindows ? [false] : [false, true])(
  'preserves existing PTYs and upgrades after panes close (short-path fallback: %s)',
  { timeout: 185_000 },
  async (fallback, { onTestFinished }) => {
    // The fallback case needs a short fake home, independently of the runner's TMPDIR.
    const temporary = await realpath(await mkdtemp(join(fallback ? '/tmp' : tmpdir(), 'chu-')))
    const profile = fallback ? join(temporary, 'long-profile-'.repeat(6)) : temporary
    const configDirectory = join(temporary, '.cota')
    const runtime = hostDirectory(profile, configDirectory)
    const bundle = join(
      root,
      isWindows ? 'release/win-unpacked' : 'release/mac-arm64/Cota.app/Contents',
    )
    const executable = join(bundle, isWindows ? 'Cota.exe' : 'MacOS/Cota')
    const archive = join(bundle, isWindows ? 'resources/app.asar' : 'Resources/app.asar')
    const sourceCopy = join(temporary, 'source.app')
    const before = isWindows
      ? packagedHostBuilds(profile, archive, executable, 'fixture-before')
      : packagedHostBuilds(
          profile,
          join(sourceCopy, 'Contents/Resources/app.asar'),
          join(sourceCopy, 'Contents/MacOS/Cota'),
          'fixture-before',
        )
    const after = packagedHostBuilds(profile, archive, executable, 'fixture-after')
    const clients: HostClient[] = []
    onTestFinished(async () => {
      for (const client of clients) client.disconnect()
      try {
        const file = join(profile, 'daemon', 'runtime.json')
        const raw = await readFile(file, 'utf8').catch(() => undefined)
        const pid = raw && (JSON.parse(raw).pid as number)
        if (pid && alive(pid)) {
          const client = await connectTerminalHost(
            profile,
            () => {},
            undefined,
            undefined,
            undefined,
            configDirectory,
          )
          try {
            await client.request('shutdown', [])
            await expect.poll(() => alive(pid), poll).toBe(false)
          } finally {
            client.disconnect()
          }
        }
      } finally {
        vi.unstubAllEnvs()
        await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      }
    }, 90_000)
    vi.stubEnv('HOME', profile)
    vi.stubEnv('USERPROFILE', profile)
    vi.stubEnv('XDG_CONFIG_HOME', join(profile, 'config'))
    vi.stubEnv('XDG_DATA_HOME', join(profile, 'data'))
    if (!isWindows) await run('/bin/cp', ['-cRP', dirname(bundle), sourceCopy])
    const first = await connectTerminalHost(
      profile,
      () => {},
      undefined,
      undefined,
      before,
      configDirectory,
    )
    clients.push(first)
    const firstPid = first.pid!
    expect(first.buildId).toBe(await before.currentId())
    const daemon = join(profile, 'daemon')
    const record = JSON.parse(await readFile(join(daemon, 'runtime.json'), 'utf8')) as unknown
    expect(record).toMatchObject({ pid: firstPid, directory: runtime, buildId: first.buildId })
    expect(await readFile(join(daemon, 'builds', 'last-good'), 'utf8')).toBe(first.buildId)
    if (isWindows) expect((await before.prepare()).command).toMatch(/Cota-Terminal-Host\.exe$/)
    else {
      if (fallback) expect(dirname(runtime)).toBe(join(configDirectory, 'daemon'))
      else expect(runtime).toBe(join(profile, 'daemon'))
      for (const name of ['host', 'agent'] as const)
        expect((await stat(hostEndpoint(runtime, name))).isSocket()).toBe(true)
      await rename(sourceCopy, join(temporary, 'replaced.app'))
    }
    const terminal = () => ({
      id: randomUUID(),
      workspaceId: randomUUID(),
      projectPath: profile,
      cwd: profile,
      workspaceKind: 'local' as const,
      cols: 80,
      rows: 24,
    })
    const options = terminal()
    const settings = {
      shellPath: isWindows ? null : '/bin/bash',
      scrollback: 1000,
    }
    await first.request('create', [options, settings])
    await first.request('write', [
      options.id,
      isWindows
        ? "[Console]::WriteLine('UPGRADE_'+'SCROLLBACK')\r"
        : "printf 'UPGRADE_%s\\n' SCROLLBACK\r",
    ])
    await expect
      .poll(
        async () =>
          (await first.request('attach', [{ ...options, attachmentId: randomUUID() }])).snapshot,
        poll,
      )
      .toContain('UPGRADE_SCROLLBACK')
    const shellPid = (await first.request('processRoots', []))[0].pid
    first.disconnect()

    const broken = {
      ...after,
      prepare: async () => {
        const build = await after.prepare()
        return { ...build, entry: join(profile, 'missing-host.js') }
      },
    }
    const updated = await connectTerminalHost(
      profile,
      () => {},
      undefined,
      undefined,
      broken,
      configDirectory,
    )
    clients.push(updated)
    expect(updated.pid).toBe(firstPid)
    expect((await updated.request('processRoots', []))[0].pid).toBe(shellPid)
    await updated.request('write', [options.id, 'exit\r'])
    await expect.poll(async () => (await updated.request('list', []))[0]?.exited, poll).toBe(true)
    const secondOptions = terminal()
    await updated.request('create', [secondOptions, settings])
    expect(updated.pid).toBe(firstPid)
    const restored = await updated.request('attach', [{ ...options, attachmentId: randomUUID() }])
    expect(restored).toMatchObject({
      exited: true,
      snapshot: expect.stringContaining('UPGRADE_SCROLLBACK'),
    })
    await updated.request('close', [options.id])
    await updated.request('close', [secondOptions.id])

    const rolledBack = terminal()
    await updated.request('create', [rolledBack, settings])
    expect(updated.buildId).toBe(await before.currentId())
    expect(updated.pid).not.toBe(firstPid)
    expect(alive(firstPid)).toBe(false)
    expect((await updated.request('list', [])).map(({ id }) => id)).toEqual([rolledBack.id])
    await updated.request('close', [rolledBack.id])
    const fallbackPid = updated.pid!
    updated.disconnect()

    const empty = await connectTerminalHost(
      profile,
      () => {},
      undefined,
      undefined,
      after,
      configDirectory,
    )
    clients.push(empty)
    expect(empty.buildId).toBe(await after.currentId())
    expect(empty.pid).not.toBe(fallbackPid)
    expect(alive(fallbackPid)).toBe(false)
    expect(await empty.request('list', [])).toEqual([])
  },
)
