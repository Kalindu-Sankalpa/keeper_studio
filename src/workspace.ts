import type { Config, Entity } from '../shared/types'
import type { Filters, ScriptFile } from '../shared/api'

export const layouts = {
  single: { label: 'Single pane', count: 1 },
  columns: { label: 'Side by side', count: 2 },
  rows: { label: 'Stacked', count: 2 },
  grid: { label: 'Four-pane grid', count: 4 },
} as const
export type WorkspaceLayout = keyof typeof layouts
export type SplitAxis = 'x' | 'y'
export const splitMinimum = 18
export const paneMinimum: Record<SplitAxis, number> = { x: 224, y: 160 }

export function splitShare(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(100 - splitMinimum, Math.max(splitMinimum, value))
    : 50
}

export type RestorableTab =
  | {
      id: string
      title: string
      kind: 'query'
      sql: string
      savedSql: string
      queryId: string
      folder?: string
      file?: ScriptFile
    }
  | {
      id: string
      title: string
      kind: 'table'
      entity: Entity
      filters: Filters
      view?: 'Data' | 'Structure'
    }
export interface WorkspaceSnapshot {
  tabId: string
  tabs: RestorableTab[]
  layout?: WorkspaceLayout
  paneIds?: string[]
  focusedPane?: number
  paneShares?: Partial<Record<SplitAxis, number>>
}

export function workspaceKey(config: Config) {
  // Keep profiles independent and omit credentials from the key and stored workspace.
  return (
    'keeper-workspace-v1:' +
    JSON.stringify([
      config.id,
      config.engine,
      config.host,
      config.port,
      config.database,
      config.username,
      config.ssh.enabled ? [config.ssh.host, config.ssh.port, config.ssh.username] : null,
    ])
  )
}
export function loadWorkspace(config: Config): WorkspaceSnapshot {
  try {
    const text = localStorage.getItem(workspaceKey(config))
    if (text) {
      const snapshot = JSON.parse(text) as WorkspaceSnapshot
      if (Array.isArray(snapshot.tabs) && typeof snapshot.tabId === 'string') return snapshot
    }
  } catch {
    // A missing or corrupt workspace should not block connecting.
  }
  return { tabs: [], tabId: '' }
}
