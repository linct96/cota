import { useEffect, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  Copy,
  GitFork,
  Pencil,
  Play,
  Plus,
  Terminal,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { unwrap } from '../../../../../shared/contracts'
import type { QuickCommand } from '../../../../../shared/contracts'
import { MAX_WORKTREE_SETUP_RULES } from '../../../../../shared/worktree-setup'
import type { WorktreeSetupRule } from '../../../../../shared/worktree-setup'
import { abbreviateHomePath, cn, folderName } from '@/lib/utils'
import { useWorkspace } from '@/state/workspace'
import { useDialogState } from '@/hooks/use-dialog-state'
import { LoadingContent } from '@/components/LoadingContent'
import { QuickCommandDialog } from '@/features/workspace/quick-commands/QuickCommandDialog'
import { WorktreeSetupRuleDialog } from '@/features/workspace/worktree/WorktreeSetupRuleDialog'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'

const MAX_QUICK_COMMANDS = 50

export function ProjectSettings({ projectPath }: { projectPath: string }) {
  const allCommands = useWorkspace((state) => state.preferences.quickCommands)
  const worktreeScan = useWorkspace((state) => state.worktreeScans[projectPath])
  const showWorktreeSetup = !worktreeScan || worktreeScan.repository.status === 'ready'

  // Worktree setup rules state
  const [rules, setRules] = useState<WorktreeSetupRule[]>([])
  const [rulesLoading, setRulesLoading] = useState(true)
  const [rulesError, setRulesError] = useState<string>()
  const [rulesAttempt, setRulesAttempt] = useState(0)
  const [ruleEditor, setRuleEditor, ruleEditorDialog] = useDialogState<{
    rule?: WorktreeSetupRule
  }>()
  const [deletingRule, setDeletingRule, deleteRuleDialog] = useDialogState<WorktreeSetupRule>()
  const [ruleDeletePending, setRuleDeletePending] = useState(false)
  const [ruleDeleteError, setRuleDeleteError] = useState<string>()
  const ruleDeleting = useRef(false)

  // Project quick commands state
  const [cmdEditor, setCmdEditor, cmdEditorDialog] = useDialogState<{
    command?: QuickCommand
  }>()
  const [deletingCmd, setDeletingCmd, deleteCmdDialog] = useDialogState<QuickCommand>()
  const [cmdDeletePending, setCmdDeletePending] = useState(false)
  const [cmdDeleteError, setCmdDeleteError] = useState<string>()
  const cmdDeleting = useRef(false)

  const [copiedId, setCopiedId] = useState<string>()
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    }
  }, [])

  useEffect(() => {
    if (!showWorktreeSetup) return
    let disposed = false
    void window.desktop
      .worktreeSetupConfig(projectPath)
      .then(unwrap)
      .then((loaded) => {
        if (!disposed) {
          setRules(loaded)
          setRulesError(undefined)
          setRulesLoading(false)
        }
      })
      .catch((failure) => {
        if (!disposed) {
          setRulesError(failure instanceof Error ? failure.message : String(failure))
          setRulesLoading(false)
        }
      })
    return () => {
      disposed = true
    }
  }, [projectPath, showWorktreeSetup, rulesAttempt])

  const projectCommands = allCommands.filter(
    (entry) => entry.scope.type === 'project' && entry.scope.projectPath === projectPath,
  )
  const rulesAtLimit = rules.length >= MAX_WORKTREE_SETUP_RULES
  const commandsAtLimit = allCommands.length >= MAX_QUICK_COMMANDS

  async function removeRule() {
    if (!deleteRuleDialog.open || !deletingRule || ruleDeleting.current) return
    ruleDeleting.current = true
    setRuleDeletePending(true)
    setRuleDeleteError(undefined)
    try {
      const nextRules = rules.filter((entry) => entry.id !== deletingRule.id)
      unwrap(await window.desktop.saveWorktreeSetupConfig(projectPath, nextRules))
      setRules(nextRules)
      setDeletingRule(undefined)
    } catch (failure) {
      setRuleDeleteError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      ruleDeleting.current = false
      setRuleDeletePending(false)
    }
  }

  async function copyCommand(entry: QuickCommand) {
    try {
      await navigator.clipboard.writeText(entry.command)
      setCopiedId(entry.id)
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => {
        setCopiedId(undefined)
      }, 1500)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function removeCommand() {
    if (!deleteCmdDialog.open || !deletingCmd || cmdDeleting.current) return
    cmdDeleting.current = true
    setCmdDeletePending(true)
    setCmdDeleteError(undefined)
    try {
      const state = useWorkspace.getState()
      await state.savePreferences({
        ...state.preferences,
        quickCommands: state.preferences.quickCommands.filter(
          (entry) => entry.id !== deletingCmd.id,
        ),
      })
      setDeletingCmd(undefined)
    } catch (cause) {
      setCmdDeleteError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      cmdDeleting.current = false
      setCmdDeletePending(false)
    }
  }

  return (
    <section
      className="project-settings flex flex-col gap-6"
      aria-labelledby="project-settings-title"
    >
      <header className="project-settings-header flex flex-col gap-1 border-b pb-4">
        <h1 id="project-settings-title" className="project-settings-title settings-page-title">
          {folderName(projectPath)}
        </h1>
        <p
          className="project-settings-path truncate font-mono text-2xs text-muted-foreground [unicode-bidi:plaintext]"
          title={abbreviateHomePath(projectPath)}
        >
          {abbreviateHomePath(projectPath)}
        </p>
      </header>

      {showWorktreeSetup && (
        <section
          className="project-worktree-setup-section flex flex-col gap-2.5"
          aria-labelledby="project-worktree-setup-title"
        >
          <header className="project-worktree-setup-header flex items-center justify-between gap-3">
            <h2
              id="project-worktree-setup-title"
              className="project-worktree-setup-title settings-section-title min-w-0 truncate"
            >
              工作树初始化配置
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="project-worktree-setup-add shrink-0 text-muted-foreground hover:text-foreground"
              disabled={rulesLoading || !!rulesError || ruleDeletePending || rulesAtLimit}
              onClick={() => setRuleEditor({})}
            >
              <Plus className="project-worktree-setup-add-icon" data-icon="inline-start" />
              新增
            </Button>
          </header>

          <LoadingContent pending={rulesLoading} label="正在读取初始化规则…" showLabel>
            {rulesError ? (
              <Alert className="project-worktree-setup-error" variant="destructive">
                <CircleAlert className="project-worktree-setup-error-icon" aria-hidden="true" />
                <AlertTitle className="project-worktree-setup-error-title">
                  无法读取初始化规则
                </AlertTitle>
                <AlertDescription className="project-worktree-setup-error-message wrap-anywhere">
                  {rulesError}
                </AlertDescription>
                <AlertAction className="project-worktree-setup-error-action">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    className="project-worktree-setup-retry"
                    onClick={() => {
                      setRulesLoading(true)
                      setRulesError(undefined)
                      setRulesAttempt((value) => value + 1)
                    }}
                  >
                    重试
                  </Button>
                </AlertAction>
              </Alert>
            ) : rules.length === 0 ? (
              <Card size="sm" className="project-worktree-setup-card gap-0 py-0">
                <Empty className="project-worktree-setup-empty py-8">
                  <EmptyMedia variant="icon" className="project-worktree-setup-empty-icon">
                    <GitFork />
                  </EmptyMedia>
                  <EmptyHeader className="project-worktree-setup-empty-header">
                    <EmptyTitle className="project-worktree-setup-empty-title">
                      尚未配置初始化规则
                    </EmptyTitle>
                  </EmptyHeader>
                </Empty>
              </Card>
            ) : (
              <Card size="sm" className="project-worktree-setup-card gap-0 py-0">
                <ul className="project-worktree-setup-list divide-y divide-border">
                  {rules.map((rule) => (
                    <li key={rule.id} className="project-worktree-rule-item">
                      <div className="project-worktree-rule-row group/row flex items-center justify-between gap-4 px-4 py-2.5 transition-colors hover:bg-muted/30">
                        <div className="project-worktree-rule-main flex min-w-0 flex-1 items-start gap-3">
                          <span
                            className="project-worktree-rule-icon mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground"
                            aria-hidden="true"
                          >
                            <GitFork className="size-3.5" />
                          </span>
                          <div className="project-worktree-rule-content flex min-w-0 flex-1 flex-col gap-1">
                            <span
                              className="project-worktree-rule-name min-w-0 truncate text-xs leading-5 font-medium text-foreground"
                              title={rule.name}
                            >
                              {rule.name}
                            </span>
                            {rule.command && (
                              <code
                                className="project-worktree-rule-command block truncate font-mono text-xs text-muted-foreground"
                                title={rule.command}
                              >
                                <span
                                  className="project-worktree-rule-prompt mr-1 opacity-50 select-none"
                                  aria-hidden="true"
                                >
                                  $
                                </span>
                                {rule.command}
                              </code>
                            )}
                          </div>
                        </div>
                        <div className="project-worktree-rule-actions flex min-h-7 shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="project-worktree-rule-edit text-muted-foreground hover:text-foreground"
                            aria-label={`编辑 ${rule.name}`}
                            disabled={ruleDeletePending}
                            onClick={() => setRuleEditor({ rule })}
                          >
                            <Pencil className="project-worktree-rule-edit-icon" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="project-worktree-rule-delete text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            aria-label={`删除 ${rule.name}`}
                            disabled={ruleDeletePending}
                            onClick={() => {
                              setRuleDeleteError(undefined)
                              setDeletingRule(rule)
                            }}
                          >
                            <Trash2 className="project-worktree-rule-delete-icon" />
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </LoadingContent>
        </section>
      )}

      <section
        className="project-quick-commands-section flex flex-col gap-2.5"
        aria-labelledby="project-quick-commands-title"
      >
        <header className="project-quick-commands-header flex items-center justify-between gap-3">
          <h2
            id="project-quick-commands-title"
            className="project-quick-commands-title settings-section-title min-w-0 truncate"
          >
            项目快捷命令
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="project-quick-commands-add shrink-0 text-muted-foreground hover:text-foreground"
            disabled={cmdDeletePending || commandsAtLimit}
            onClick={() => setCmdEditor({})}
          >
            <Plus className="project-quick-commands-add-icon" data-icon="inline-start" />
            新增
          </Button>
        </header>

        {projectCommands.length === 0 ? (
          <Card size="sm" className="project-quick-commands-card gap-0 py-0">
            <Empty className="project-quick-commands-empty py-8">
              <EmptyMedia variant="icon" className="project-quick-commands-empty-icon">
                <Terminal />
              </EmptyMedia>
              <EmptyHeader className="project-quick-commands-empty-header">
                <EmptyTitle className="project-quick-commands-empty-title">
                  尚未保存项目快捷命令
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          </Card>
        ) : (
          <Card size="sm" className="project-quick-commands-card gap-0 py-0">
            <ul className="quick-commands-list divide-y divide-border">
              {projectCommands.map((entry) => (
                <li key={entry.id} className="quick-commands-list-item">
                  <div className="quick-commands-list-row group/row flex items-center justify-between gap-4 px-4 py-2.5 transition-colors hover:bg-muted/30">
                    <div className="quick-commands-list-main flex min-w-0 flex-1 items-center gap-3">
                      <span
                        className="quick-commands-list-icon flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                        aria-hidden="true"
                      >
                        <Play className="size-3.5" />
                      </span>
                      <div className="quick-commands-list-content flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="quick-commands-list-heading flex min-w-0 flex-wrap items-center gap-2">
                          <span
                            className="quick-commands-list-name min-w-0 truncate text-xs leading-5 font-medium text-foreground"
                            title={entry.name}
                          >
                            {entry.name}
                          </span>
                        </div>
                        <code
                          className="quick-commands-list-command block truncate font-mono text-xs text-muted-foreground"
                          title={entry.command}
                        >
                          <span
                            className="quick-commands-list-prompt mr-1 opacity-50 select-none"
                            aria-hidden="true"
                          >
                            $
                          </span>
                          {entry.command}
                        </code>
                      </div>
                    </div>
                    <div
                      className={cn(
                        'quick-commands-list-actions flex min-h-7 shrink-0 items-center gap-1',
                        copiedId === entry.id
                          ? 'opacity-100'
                          : 'opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100',
                      )}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="quick-commands-list-copy text-muted-foreground hover:text-foreground"
                        aria-label={
                          copiedId === entry.id ? '已复制命令' : `复制 ${entry.name} 命令`
                        }
                        disabled={cmdDeletePending}
                        onClick={() => void copyCommand(entry)}
                      >
                        {copiedId === entry.id ? (
                          <Check className="quick-commands-list-copied-icon" />
                        ) : (
                          <Copy className="quick-commands-list-copy-icon" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="quick-commands-list-edit text-muted-foreground hover:text-foreground"
                        aria-label={`编辑 ${entry.name}`}
                        disabled={cmdDeletePending}
                        onClick={() => setCmdEditor({ command: entry })}
                      >
                        <Pencil className="quick-commands-list-edit-icon" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="quick-commands-list-delete text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        aria-label={`删除 ${entry.name}`}
                        disabled={cmdDeletePending}
                        onClick={() => {
                          setCmdDeleteError(undefined)
                          setDeletingCmd(entry)
                        }}
                      >
                        <Trash2 className="quick-commands-list-delete-icon" />
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      <WorktreeSetupRuleDialog
        {...ruleEditorDialog}
        projectPath={projectPath}
        rules={rules}
        rule={ruleEditor?.rule}
        onSaved={setRules}
        onOpenChange={(open) => {
          if (!open) setRuleEditor(undefined)
        }}
      />

      <AlertDialog
        {...deleteRuleDialog}
        onOpenChange={(open, details) => {
          if (ruleDeleting.current) details.cancel()
          else if (!open) setDeletingRule(undefined)
        }}
      >
        <AlertDialogContent className="worktree-setup-rule-delete-dialog">
          <AlertDialogHeader className="worktree-setup-rule-delete-header">
            <AlertDialogTitle className="worktree-setup-rule-delete-title">
              删除「{deletingRule?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription className="worktree-setup-rule-delete-description">
              仅移除初始化规则，不影响已创建的工作树。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {ruleDeleteError && (
            <Alert className="worktree-setup-rule-delete-error" variant="destructive">
              <CircleAlert className="worktree-setup-rule-delete-error-icon" aria-hidden="true" />
              <AlertTitle className="worktree-setup-rule-delete-error-title">
                无法删除初始化规则
              </AlertTitle>
              <AlertDescription className="worktree-setup-rule-delete-error-message wrap-anywhere">
                {ruleDeleteError}
              </AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter className="worktree-setup-rule-delete-footer">
            <AlertDialogCancel
              className="worktree-setup-rule-delete-cancel"
              disabled={ruleDeletePending}
            >
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              className="worktree-setup-rule-delete-confirm"
              variant="destructive"
              disabled={ruleDeletePending}
              onClick={(event) => {
                event.preventDefault()
                void removeRule()
              }}
            >
              删除规则
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <QuickCommandDialog
        {...cmdEditorDialog}
        command={cmdEditor?.command}
        projectPath={projectPath}
        initialScope="project"
        onOpenChange={(open) => {
          if (!open) setCmdEditor(undefined)
        }}
      />

      <AlertDialog
        {...deleteCmdDialog}
        onOpenChange={(open, details) => {
          if (cmdDeleting.current) details.cancel()
          else if (!open) setDeletingCmd(undefined)
        }}
      >
        <AlertDialogContent className="quick-command-delete-dialog">
          <AlertDialogHeader className="quick-command-delete-header">
            <AlertDialogTitle className="quick-command-delete-title">
              删除「{deletingCmd?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription className="quick-command-delete-description">
              仅移除保存的命令，不会停止已运行的终端。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {cmdDeleteError && (
            <Alert className="quick-command-delete-error" variant="destructive">
              <CircleAlert className="quick-command-delete-error-icon" aria-hidden="true" />
              <AlertTitle className="quick-command-delete-error-title">无法删除快捷命令</AlertTitle>
              <AlertDescription className="quick-command-delete-error-message wrap-anywhere">
                {cmdDeleteError}
              </AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter className="quick-command-delete-footer">
            <AlertDialogCancel className="quick-command-delete-cancel" disabled={cmdDeletePending}>
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              className="quick-command-delete-confirm"
              variant="destructive"
              disabled={cmdDeletePending}
              onClick={(event) => {
                event.preventDefault()
                void removeCommand()
              }}
            >
              删除命令
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
