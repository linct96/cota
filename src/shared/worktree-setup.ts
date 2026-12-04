import { z } from 'zod'

export const MAX_WORKTREE_SETUP_RULES = 20

export const worktreeSetupSchema = z.object({
  command: z
    .string()
    .trim()
    .max(16384, '初始化命令不能超过 16,384 字符。')
    .refine((value) => !value.includes('\0'), '命令包含无效字符。'),
  copyFiles: z
    .array(
      z
        .string()
        .max(1024)
        .refine((value) => {
          const parts = value.split('/')
          return (
            !!value &&
            // eslint-disable-next-line no-control-regex -- Reject control characters at the filesystem boundary.
            !/[\\:\u0000-\u001f\u007f]/.test(value) &&
            parts.every(
              (part) =>
                !!part &&
                !/[ .]$/.test(part) &&
                !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) &&
                !['.git', 'node_modules'].includes(part.toLowerCase()),
            )
          )
        }, '请使用项目内的相对文件路径；不支持目录、符号链接、.git 或 node_modules。'),
    )
    .max(100, '最多复制 100 个文件。'),
})

export type WorktreeSetupConfig = z.infer<typeof worktreeSetupSchema>

export const worktreeSetupRuleSchema = worktreeSetupSchema
  .extend({
    id: z.string().regex(/^[\w-]{1,64}$/, '初始化规则标识无效。'),
    name: z
      .string()
      .trim()
      .min(1, '请输入规则名称。')
      .max(80, '规则名称最多 80 字符。')
      .refine((value) => !/[\0\r\n]/.test(value), '规则名称不能包含换行或空字符。'),
  })
  .refine(
    (value) => value.command.length > 0 || value.copyFiles.length > 0,
    '请至少填写复制本地文件或初始化命令。',
  )

export const worktreeSetupRulesSchema = z
  .array(worktreeSetupRuleSchema)
  .max(MAX_WORKTREE_SETUP_RULES, `每个项目最多配置 ${MAX_WORKTREE_SETUP_RULES} 条初始化规则。`)
  .refine(
    (rules) => new Set(rules.map((rule) => rule.id)).size === rules.length,
    '初始化规则标识重复。',
  )

export type WorktreeSetupRule = z.infer<typeof worktreeSetupRuleSchema>

export function parseWorktreeSetupRules(value: unknown): WorktreeSetupRule[] {
  if (Array.isArray(value)) return worktreeSetupRulesSchema.parse(value)
  const legacy = worktreeSetupSchema.parse(value)
  if (!legacy.command && legacy.copyFiles.length === 0) return []
  return [{ id: 'default', name: '默认初始化', ...legacy }]
}

export interface WorktreeSetupRun {
  status: 'running' | 'succeeded' | 'failed' | 'interrupted'
  startedAt: string
  finishedAt?: string
  log: string
  definition: WorktreeSetupConfig
  ruleId?: string
  ruleName?: string
}

export interface WorktreeSetupSnapshot {
  running: boolean
  rules: WorktreeSetupRule[]
  run?: WorktreeSetupRun
}

export function setupFileLines(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ]
}
