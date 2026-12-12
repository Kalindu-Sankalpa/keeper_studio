import type { Result } from './types'

export interface MysqlBackupOptions {
  schema: string
  contents: 'structure-data' | 'structure' | 'data'
  routines: boolean
  events: boolean
}

export type MysqlServerSection = 'overview' | 'sessions' | 'variables' | 'statements'

export interface MysqlServerResult {
  result: Result
  capturedAt: number
}
