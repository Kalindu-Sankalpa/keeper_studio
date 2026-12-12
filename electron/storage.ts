import { safeStorage } from 'electron'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { defaults, type Config } from '../shared/types'
import type { SavedQuery } from '../shared/api'
const keyringWarning =
  'The system keyring is unavailable. Enter the password or passphrase again when reconnecting.'
export class Storage {
  private db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA busy_timeout = 5000')
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
    if (version < 1) {
      this.db.exec(`BEGIN;
    CREATE TABLE connections(id TEXT PRIMARY KEY, data TEXT NOT NULL, secret BLOB, last_used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE saved_queries(id TEXT PRIMARY KEY, name TEXT NOT NULL, sql TEXT NOT NULL);
    CREATE TABLE history(id INTEGER PRIMARY KEY, sql TEXT NOT NULL, connection TEXT NOT NULL, time INTEGER NOT NULL);
    PRAGMA user_version=1;
    COMMIT;
   `)
    }
    if (version < 2) {
      this.db.exec(`BEGIN;
        ALTER TABLE saved_queries ADD COLUMN folder TEXT NOT NULL DEFAULT '';
        ALTER TABLE saved_queries ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version=2;
        COMMIT;`)
    }
    if (version < 3) {
      this.db.exec(`BEGIN;
        CREATE TABLE script_files(id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE);
        PRAGMA user_version=3;
        COMMIT;`)
    }
  }
  rememberScript(path: string) {
    return String(
      this.db
        .prepare(
          'INSERT INTO script_files(id,path) VALUES (?,?) ON CONFLICT(path) DO UPDATE SET path=excluded.path RETURNING id',
        )
        .get(randomUUID(), path)?.id,
    )
  }
  scriptPath(id: string) {
    const row = this.db.prepare('SELECT path FROM script_files WHERE id=?').get(id)
    if (!row) throw Error('Open the SQL file again to grant access')
    return String(row.path)
  }
  private read(data: string): Config {
    const stored = JSON.parse(data),
      initial = defaults()
    return {
      ...initial,
      ...stored,
      ssh: { ...initial.ssh, ...stored.ssh },
      ssl: { ...initial.ssl, ...stored.ssl },
    }
  }
  list() {
    return (
      this.db
        .prepare("SELECT data,last_used FROM connections ORDER BY json_extract(data,'$.name') COLLATE NOCASE")
        .all() as { data: string; last_used: number }[]
    ).map((row) => ({ ...this.read(row.data), lastUsed: row.last_used }))
  }
  get(id: string) {
    const row = this.db.prepare('SELECT data,secret FROM connections WHERE id=?').get(id) as
      | { data: string; secret: Buffer | null }
      | undefined
    if (!row) throw Error('Connection was removed')
    const config = this.read(row.data)
    if (row.secret) {
      try {
        const secret = JSON.parse(safeStorage.decryptString(Buffer.from(row.secret)))
        config.password = secret.password
        config.ssh.password = secret.ssh
        config.ssh.passphrase = secret.passphrase
      } catch {
        return { config, warning: keyringWarning }
      }
    }
    return { config }
  }
  save(config: Config) {
    const id = config.id || randomUUID()
    const { password } = config,
      { password: ssh, passphrase } = config.ssh
    const data = JSON.stringify({
      ...config,
      id,
      password: '',
      ssh: { ...config.ssh, password: '', passphrase: '' },
    })
    let secret: Buffer | null = null,
      warning: string | undefined
    if (password || ssh || passphrase) {
      try {
        if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend() === 'basic_text')
          throw Error(keyringWarning)
        secret = safeStorage.encryptString(JSON.stringify({ password, ssh, passphrase }))
      } catch {
        warning = keyringWarning
      }
    }
    this.db
      .prepare(
        'INSERT INTO connections(id,data,secret) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,secret=COALESCE(excluded.secret,CASE WHEN ? THEN connections.secret END)',
      )
      .run(id, data, secret, warning ? 1 : 0)
    return { id, warning }
  }
  recent(id: string) {
    this.db.prepare('UPDATE connections SET last_used=? WHERE id=?').run(Date.now(), id)
  }
  remove(id: string) {
    this.db.prepare('DELETE FROM connections WHERE id=?').run(id)
  }
  saved() {
    return this.db
      .prepare('SELECT id,name,sql,folder,pinned FROM saved_queries ORDER BY pinned DESC,name COLLATE NOCASE')
      .all()
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        sql: String(row.sql),
        folder: String(row.folder),
        pinned: Boolean(row.pinned),
      }))
  }
  saveQuery(q: SavedQuery) {
    const id = q.id || randomUUID()
    if (!q.name.trim()) throw Error('Enter a query name')
    this.db
      .prepare(
        `INSERT INTO saved_queries(id,name,sql,folder,pinned) VALUES (?,?,?,COALESCE(?,''),COALESCE(?,0))
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,sql=excluded.sql,
      folder=COALESCE(?,saved_queries.folder),pinned=COALESCE(?,saved_queries.pinned)`,
      )
      .run(
        id,
        q.name.trim(),
        q.sql,
        q.folder?.trim() ?? null,
        q.pinned === undefined ? null : Number(q.pinned),
        q.folder?.trim() ?? null,
        q.pinned === undefined ? null : Number(q.pinned),
      )
    return id
  }
  removeQuery(id: string) {
    this.db.prepare('DELETE FROM saved_queries WHERE id=?').run(id)
  }
  history() {
    return this.db
      .prepare('SELECT * FROM history ORDER BY id DESC LIMIT 200')
      .all()
      .map((row) => ({
        id: Number(row.id),
        sql: String(row.sql),
        connection: String(row.connection),
        time: Number(row.time),
      }))
  }
  log(connection: string, sql: string) {
    this.db
      .prepare('INSERT INTO history(sql,connection,time) VALUES (?,?,?)')
      .run(sql, connection, Date.now())
  }
  close() {
    this.db.close()
  }
}
