export type Engine = 'sqlite' | 'postgres' | 'mysql'
export type DatabaseEngine = Engine | 'mongodb' | 'redis'
export const enginePorts: Record<DatabaseEngine, number> = {
  sqlite: 0,
  postgres: 5432,
  mysql: 3306,
  mongodb: 27017,
  redis: 6379,
}
export function isSqlEngine(engine: DatabaseEngine): engine is Engine {
  return engine === 'sqlite' || engine === 'postgres' || engine === 'mysql'
}
export function sqlEngine(engine?: DatabaseEngine): Engine {
  if (!engine || !isSqlEngine(engine)) throw Error('Connect to a SQL database first')
  return engine
}
export type Row = Record<string, any>
export interface Config {
  id: string
  name: string
  engine: DatabaseEngine
  database: string
  maintenanceDatabase?: string
  host: string
  port: number
  username: string
  password: string
  folder: string
  color: string
  readOnly: boolean
  mongo?: { srv: boolean; authDatabase: string }
  ssl: { enabled: boolean; rejectUnauthorized: boolean; ca: string; cert: string; key: string }
  ssh: {
    enabled: boolean
    host: string
    port: number
    username: string
    method: 'password' | 'key' | 'agent'
    password: string
    key: string
    passphrase: string
    fingerprint: string
  }
}
export function defaults(): Config {
  return {
    id: '',
    name: '',
    engine: 'sqlite',
    database: '',
    host: 'localhost',
    port: 5432,
    username: '',
    password: '',
    folder: '',
    color: '#6abba3',
    readOnly: false,
    ssl: { enabled: false, rejectUnauthorized: true, ca: '', cert: '', key: '' },
    ssh: {
      enabled: false,
      host: '',
      port: 22,
      username: '',
      method: 'agent',
      password: '',
      key: '',
      passphrase: '',
      fingerprint: '',
    },
  }
}
export interface Entity {
  name: string
  schema: string
  kind: string
}
export interface ForeignKeyLink {
  name: string
  from: Entity
  to: Entity
  fromColumn: string
  toColumn: string
}
export interface Result {
  columns: string[]
  rows: Row[]
  affected: number
  ms: number
  truncated?: boolean
}
export interface Mutation {
  type: 'insert' | 'update' | 'delete'
  keys: Row
  original?: Row
  changes: Row
}
export interface Query {
  sql: string
  params: any[]
}
export function parseUrl(input: string): Config {
  const u = new URL(input),
    c = defaults(),
    scheme = u.protocol.slice(0, -1)
  if (
    !['postgres', 'postgresql', 'mysql', 'sqlite', 'mongodb', 'mongodb+srv', 'redis', 'rediss'].includes(
      scheme,
    )
  )
    throw Error('Use a PostgreSQL, MySQL, SQLite, MongoDB or Redis URL')
  c.engine =
    scheme === 'postgresql'
      ? 'postgres'
      : scheme === 'mongodb+srv'
        ? 'mongodb'
        : scheme === 'rediss'
          ? 'redis'
          : (scheme as DatabaseEngine)
  c.database = decodeURIComponent(c.engine === 'sqlite' ? u.pathname : u.pathname.slice(1))
  if (c.engine === 'sqlite' && u.hostname) throw Error('Use sqlite:///absolute/path')
  c.host = u.hostname.replace(/^\[|\]$/g, '')
  c.port = Number(u.port || (c.engine === 'sqlite' ? c.port : enginePorts[c.engine]))
  c.username = decodeURIComponent(u.username)
  c.password = decodeURIComponent(u.password)
  c.name = c.database.split('/').pop() || c.host
  const mode = u.searchParams.get('sslmode')
  if (mode && mode !== 'disable') c.ssl.enabled = true
  if (c.engine === 'redis') {
    c.database ||= '0'
    c.ssl.enabled = scheme === 'rediss'
  }
  if (c.engine === 'mongodb') {
    const srv = scheme === 'mongodb+srv'
    if (c.host.includes(',') || (srv && u.port)) throw Error('Enter a single MongoDB host or an SRV hostname')
    c.mongo = { srv, authDatabase: u.searchParams.get('authSource') || c.database || (srv ? '' : 'admin') }
    const tls = u.searchParams.get('tls') ?? u.searchParams.get('ssl')
    c.ssl.enabled = tls === null ? srv : tls === 'true'
  }
  return c
}
