import type { ProjectWorkspace, WorktreeState } from '../../../../../shared/contracts'

export interface ProjectSidebarActions {
  rememberMenuTrigger: (trigger: HTMLElement | null) => void
  createWorkspace: (projectPath: string, trigger: HTMLElement | null) => void
  editWorkspace: (
    workspace: ProjectWorkspace,
    scan: WorktreeState | undefined,
    trigger: HTMLElement | null,
  ) => void
  createGroup: (projectPath: string, trigger: HTMLElement | null) => void
  moveProject: (projectPath: string, groupId: string | null) => void
  removeProject: (projectPath: string) => void
  removeWorkspace: (workspace: ProjectWorkspace, mode?: 'unlink') => void
  createWorktree: (projectPath: string) => void
  openProjectSettings: (projectPath: string) => void
}
