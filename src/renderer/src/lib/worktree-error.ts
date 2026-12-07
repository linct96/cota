export interface ParsedWorktreeError {
  summary: string
  path?: string
  operationId?: string
}

export function parseWorktreeErrorMessage(
  message: string,
  fallback?: { path?: string; operationId?: string },
): ParsedWorktreeError {
  const summaryLines: string[] = []
  let path = fallback?.path
  let operationId = fallback?.operationId

  for (const rawLine of message.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('目录：')) {
      path ||= line.slice('目录：'.length).trim()
    } else if (line.startsWith('操作：')) {
      operationId ||= line.slice('操作：'.length).trim()
    } else {
      summaryLines.push(rawLine)
    }
  }

  return {
    summary: summaryLines.join('\n').trim() || message,
    path,
    operationId,
  }
}
