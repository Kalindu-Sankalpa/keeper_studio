import type { SchemaModel } from './model'
import type { CompletionTable } from './completion'
import type { AccountAction, AccountDirectory, AccountName } from './accounts'
import type { TableFilter } from './filters'
import type { MysqlBackupOptions, MysqlServerResult, MysqlServerSection } from './mysqlTools'
import type { MongoCollection, MongoRequest, NativeResult, RedisKey, RedisPage, RedisValue } from './native'
import type { Config, Entity, ForeignKeyLink, Mutation, Query, Result, Row } from './types'
export interface SavedQuery {
  id: string
  name: string
  sql: string
  folder?: string
  pinned?: boolean
}
export interface HistoryEntry {
  id: number
  sql: string
  connection: string
  time: number
}
export interface Structure {
  columns: Row[]
  indexes: Row[]
  foreignKeys: Row[]
  triggers: Row[]
}
export interface Filters {
  page: number
  size: number
  count: boolean
  sort: string
  desc: boolean
  mode: string
  raw: string
  rules: TableFilter[]
  combine: 'AND' | 'OR'
}
export type TransactionState = 'idle' | 'open' | 'failed'
export interface QueryExecution {
  results: Result[]
  error?: string
  transaction: TransactionState
}
export interface ConnectionStatus {
  version: string
  latency: number
}
export type DatabaseChange =
  | { action: 'create'; name: string; collection?: string }
  | { action: 'drop'; name: string }
export interface ScriptFile {
  id: string
  path: string
  name: string
  revision: string
}
export interface Operations {
  listConnections: [[], (Config & { lastUsed: number })[]]
  getConnection: [[string], { config: Config; warning?: string }]
  saveConnection: [[Config], { id: string; warning?: string }]
  removeConnection: [[string], void]
  test: [[Config], ConnectionStatus]
  connect: [[Config], ConnectionStatus]
  disconnect: [[], void]
  changeDatabase: [[DatabaseChange], void]
  exportDatabase: [[string], string | null]
  importDatabase: [[string, string?], string | null]
  cancelDatabaseTransfer: [[], boolean]
  mongoDatabases: [[], string[]]
  mongoCollections: [[string], MongoCollection[]]
  mongoRun: [[MongoRequest], NativeResult]
  redisKeys: [[string, string, RedisKey[]], RedisPage]
  redisDatabases: [[], string[]]
  redisValue: [[string, number, string], RedisValue]
  redisTtl: [[string, number | null], boolean]
  redisCommand: [[string], NativeResult]
  catalog: [
    [],
    {
      entities: Entity[]
      columns: Record<string, Row[]>
      completionTables: CompletionTable[]
      completionSchema: string
      databases: string[]
    },
  ]
  structure: [[Entity], Structure]
  relationships: [[], ForeignKeyLink[]]
  listAccounts: [[], AccountDirectory]
  accountGrants: [[AccountName?], string[]]
  changeAccount: [[AccountAction], void]
  saveDiagram: [[Uint8Array], boolean]
  modelObjects: [[], Entity[]]
  reverseEngineer: [[Entity[]], SchemaModel]
  openModel: [['model' | 'sql'], SchemaModel | null]
  saveModel: [[SchemaModel, 'model' | 'sql'], boolean]
  query: [[Query[], string, string], QueryExecution]
  explain: [[Query], string]
  openScript: [[], { file: ScriptFile; sql: string } | null]
  reloadScript: [[string], { file: ScriptFile; sql: string }]
  saveScript: [[string, ScriptFile?], ScriptFile | null]
  cancel: [[string], boolean]
  page: [[Entity, Filters], Result & { total: number | null; hasNext: boolean }]
  apply: [[Entity, Mutation[], boolean], Query[]]
  saved: [[], SavedQuery[]]
  saveQuery: [[SavedQuery], string]
  removeQuery: [[string], void]
  history: [[], HistoryEntry[]]
  pick: [['sqlite' | 'certificate' | 'import'], string | undefined]
  sample: [[string], Row[]]
  import: [[string, Entity, Record<string, string>], number]
  backupSqlite: [[], string | null]
  restoreSqlite: [[], string | null]
  backupMysql: [[MysqlBackupOptions], { path: string; bytes: number } | null]
  restoreMysql: [[string], string | null]
  cancelMysqlTransfer: [[], boolean]
  mysqlServer: [[MysqlServerSection], MysqlServerResult]
  queryToFile: [[Query, string, string?], number | null]
  export: [[string, Entity | null, Result | null, string?], number | null]
}
export type StudioApi = {
  [K in keyof Operations]: (...args: Operations[K][0]) => Promise<Operations[K][1]>
} & {
  onOpenFile: (callback: (path: string) => void) => () => void
  ready: () => void
}
export const operations = {
  listConnections: 1,
  getConnection: 1,
  saveConnection: 1,
  removeConnection: 1,
  test: 1,
  connect: 1,
  disconnect: 1,
  changeDatabase: 1,
  exportDatabase: 1,
  importDatabase: 1,
  cancelDatabaseTransfer: 1,
  mongoDatabases: 1,
  mongoCollections: 1,
  mongoRun: 1,
  redisKeys: 1,
  redisDatabases: 1,
  redisValue: 1,
  redisTtl: 1,
  redisCommand: 1,
  catalog: 1,
  structure: 1,
  relationships: 1,
  listAccounts: 1,
  accountGrants: 1,
  changeAccount: 1,
  saveDiagram: 1,
  modelObjects: 1,
  reverseEngineer: 1,
  openModel: 1,
  saveModel: 1,
  query: 1,
  explain: 1,
  openScript: 1,
  reloadScript: 1,
  saveScript: 1,
  cancel: 1,
  page: 1,
  apply: 1,
  saved: 1,
  saveQuery: 1,
  removeQuery: 1,
  history: 1,
  pick: 1,
  sample: 1,
  import: 1,
  backupSqlite: 1,
  restoreSqlite: 1,
  backupMysql: 1,
  restoreMysql: 1,
  cancelMysqlTransfer: 1,
  mysqlServer: 1,
  queryToFile: 1,
  export: 1,
} satisfies Record<keyof Operations, 1>
