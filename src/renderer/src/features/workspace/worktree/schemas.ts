import { z } from 'zod'
import { worktreeBranchSegment } from '../../../../../shared/worktree-names'
import { setupFileLines, worktreeSetupSchema } from '../../../../../shared/worktree-setup'

export const worktreeSetupFormSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, '请输入规则名称。')
      .max(80, '规则名称最多 80 字符。')
      .refine((value) => !/[\0\r\n]/.test(value), '规则名称不能包含换行或空字符。'),
    command: worktreeSetupSchema.shape.command,
    copyFiles: z
      .string()
      .max(110000, '复制文件配置过长。')
      .superRefine((value, context) => {
        const result = worktreeSetupSchema.shape.copyFiles.safeParse(setupFileLines(value))
        if (!result.success)
          context.addIssue({ code: 'custom', message: result.error.issues[0].message })
      }),
  })
  .refine(
    (value) => value.command.trim().length > 0 || setupFileLines(value.copyFiles).length > 0,
    {
      path: ['command'],
      message: '请至少填写复制本地文件或初始化命令。',
    },
  )

export const worktreeFormSchema = z.object({
  name: z
    .string()
    .max(1024, '名称最多 1024 字符。')
    .regex(/^[^\0\r\n/]*$/, '名称不能包含斜杠、换行或空字符。')
    .refine((value) => !!worktreeBranchSegment(value), '名称需包含字母、数字或下划线。'),
  baseRef: z
    .string()
    .refine((value) => !!value.trim(), '请选择基础引用。')
    .max(1024, '基础引用最多 1024 字符。')
    .regex(/^[^\0\r\n]*$/, '基础引用不能包含换行或空字符。'),
})
