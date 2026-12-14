import { Unicode11Addon } from '@xterm/addon-unicode11'
import type { Terminal as HeadlessTerminal } from '@xterm/headless'
import type { Terminal } from '@xterm/xterm'

// Keep emoji widths identical when serializing and replaying terminal snapshots.
export function enableTerminalUnicode(terminal: Terminal | HeadlessTerminal): void {
  terminal.loadAddon(new Unicode11Addon())
  terminal.unicode.activeVersion = '11'
}
