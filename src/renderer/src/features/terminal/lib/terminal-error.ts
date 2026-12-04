export type TerminalErrorPresentation = {
  title: string
  detail?: string
  tone: 'warning' | 'destructive'
}

const KNOWN_ERROR_RULES: {
  pattern: RegExp
  title: string
  tone: 'warning' | 'destructive'
}[] = [
  {
    pattern: /终端视图渲染超时/,
    title: '终端视图无响应',
    tone: 'warning',
  },
  {
    pattern: /接收过慢|读取过慢/,
    title: '终端输出过快，连接已暂停',
    tone: 'warning',
  },
  {
    pattern: /Terminal Host 请求超时/,
    title: '终端响应超时',
    tone: 'warning',
  },
  {
    pattern: /终端快照过大/,
    title: '终端输出内容过大，无法恢复视图',
    tone: 'warning',
  },
  {
    pattern: /终端会话不存在或已结束/,
    title: '终端会话已结束',
    tone: 'warning',
  },
  {
    pattern: /Terminal Host.*(?:连接已断开|未连接|连接已变化)|终端连接已断开|终端视图已断开/,
    title: '终端连接已断开',
    tone: 'warning',
  },
]

export function describeTerminalError(rawError?: string): TerminalErrorPresentation {
  const normalized = rawError?.trim() || ''
  if (!normalized) {
    return { title: '未能恢复终端', tone: 'warning' }
  }
  for (const rule of KNOWN_ERROR_RULES) {
    if (rule.pattern.test(normalized)) {
      return {
        title: rule.title,
        detail: normalized !== rule.title ? normalized : undefined,
        tone: rule.tone,
      }
    }
  }
  const firstLine = normalized.split(/\r?\n/)[0]?.trim() || normalized
  const hasExtraDetail = firstLine !== normalized || normalized.length > 72
  return {
    title: firstLine,
    detail: hasExtraDetail ? normalized : undefined,
    tone: 'destructive',
  }
}
