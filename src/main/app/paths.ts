import { join } from 'node:path'
import { homedir } from 'node:os'

export function appConfigDirectory(packaged: boolean): string {
  return join(homedir(), packaged ? '.cota' : '.cota-dev')
}

export function daemonDataDirectory(userData: string): string {
  return join(userData, 'daemon')
}

export function accountPaths(configDirectory: string) {
  return {
    providers: join(configDirectory, 'providers.json'),
    auth: join(configDirectory, 'auth.json'),
  }
}

export function appPaths(configDirectory: string, userData: string) {
  const cache = join(userData, 'cache')
  const state = join(userData, 'state')
  return {
    config: join(configDirectory, 'config.json'),
    legacyConfig: join(userData, 'config.json'),
    accounts: accountPaths(configDirectory),
    modelPricing: join(configDirectory, 'model-pricing.json'),
    worktrees: join(configDirectory, 'worktrees'),
    agentCliCache: join(cache, 'agent-cli.json'),
    hostingAccountsCache: join(cache, 'code-hosting-accounts.json'),
    usageAnalyticsCache: join(cache, 'usage-analytics'),
    workspaceState: join(state, 'workspace.json'),
    usageRefreshState: join(state, 'usage-refresh-state.json'),
    worktreeSetups: join(state, 'worktree-setups'),
  }
}
