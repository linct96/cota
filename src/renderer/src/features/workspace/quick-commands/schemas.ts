import { z } from 'zod'
import type { QuickCommand } from '../../../../../shared/contracts'

export const GLOBAL_SCOPE_VALUE = 'global'
const PROJECT_SCOPE_PREFIX = 'project:'

export function encodeQuickCommandScope(scope: QuickCommand['scope']): string {
  return scope.type === 'global'
    ? GLOBAL_SCOPE_VALUE
    : `${PROJECT_SCOPE_PREFIX}${scope.projectPath}`
}

export function decodeQuickCommandScope(value: string): QuickCommand['scope'] | null {
  if (value === GLOBAL_SCOPE_VALUE) return { type: 'global' }
  if (value.startsWith(PROJECT_SCOPE_PREFIX)) {
    const projectPath = value.slice(PROJECT_SCOPE_PREFIX.length)
    if (projectPath.trim()) return { type: 'project', projectPath }
  }
  return null
}

export const quickCommandFormSchema = z.object({
  scope: z.string().refine((value) => decodeQuickCommandScope(value) !== null, '请选择作用域。'),
  name: z
    .string()
    .max(80, '名称最多 80 字符。')
    .refine((value) => !!value.trim(), '命令名称不能为空。')
    .regex(/^[^\0\r\n]*$/, '名称不能包含换行或空字符。'),
  command: z
    .string()
    .max(8192, '命令最多 8192 字符。')
    .refine((value) => !!value.trim(), 'Shell 命令不能为空。')
    // oxlint-disable-next-line no-control-regex -- Allow line breaks and tabs, not terminal escape sequences.
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/, '命令不能包含控制字符。'),
})
