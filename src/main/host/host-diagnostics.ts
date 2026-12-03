import { appendFileSync, renameSync, statSync } from 'node:fs'

export type HostDiagnostic = (event: string, fields?: Record<string, string | number>) => void

export function hostDiagnostics(file: string): HostDiagnostic {
  return (event, fields) => {
    try {
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= 256 * 1024)
        renameSync(file, `${file}.1`)
      // Callers supply only protocol operation names, error codes, counters and timestamps.
      appendFileSync(
        file,
        `${JSON.stringify({ ...fields, at: new Date().toISOString(), event })}\n`,
        {
          mode: 0o600,
        },
      )
    } catch {
      // Diagnostics must not prevent recovery.
    }
  }
}

export function hostErrorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return typeof code === 'string' && /^[A-Z_0-9]{1,32}$/.test(code) ? code : 'UNKNOWN'
}
