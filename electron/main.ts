import { importMySqlModel } from '../shared/mysqlModelImport'
import { modelSql, validateModel } from '../shared/model'
import { app, BrowserWindow, dialog, ipcMain, Menu, session as browserSession } from 'electron'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { constants, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { open, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { Storage } from './storage'
import { Session } from './session'
import { readScript, saveScript, sqlExtension } from './scripts'
import { backupMysql, restoreMysql, validateMysqlTools, validateMysqlSchema } from './mysqlBackup'
import { backupRemote, restoreRemote } from './remoteBackup'
import { databaseName, mongoDatabaseName } from '../shared/databases'
import type { MysqlBackupOptions } from '../shared/mysqlTools'
import { operations, type StudioApi, type Operations } from '../shared/api'
import { isSqlEngine, type Config } from '../shared/types'
app.setName('Keeper Studio')
if (!app.isPackaged && process.env.KEEPER_USER_DATA) app.setPath('userData', process.env.KEEPER_USER_DATA)
const rendererPath = join(__dirname, '../dist-renderer/index.html')
const dev = !app.isPackaged ? process.env.KEEPER_DEV_URL : undefined
const rendererUrl = dev || pathToFileURL(rendererPath).href
let main: BrowserWindow,
  storage: Storage,
  active: Session | undefined,
  ready = false,
  pending = '',
  connectionGeneration = 0
const imports = new Set<string>()
const formats: Record<string, string> = { csv: 'csv', json: 'json', ndjson: 'ndjson', sql: 'sql', md: 'md' }
const scriptFilters = [{ name: 'SQL script', extensions: ['sql'] }]
async function loadScript(path: string, id?: string) {
  const { sql, revision } = await readScript(path)
  return { sql, file: { id: id || storage.rememberScript(path), path, name: basename(path), revision } }
}
function current() {
  if (!active) throw Error('Connect to a database first')
  return active
}
function mysqlConnection() {
  const connection = current()
  if (connection.config.engine !== 'mysql') throw Error('Connect to MySQL first')
  return connection
}
function mysqlTransferConnection() {
  const connection = mysqlConnection()
  validateMysqlTools(connection.config)
  if (connection.hasTransaction) throw Error('Commit or roll back the open transaction before continuing')
  return connection
}
function databaseConnection() {
  const connection = current()
  if (connection.config.engine === 'sqlite' || connection.config.engine === 'redis')
    throw Error('Choose a SQL server or MongoDB connection')
  return connection
}
function transferFormat(connection: Session, name: string) {
  databaseName(name)
  switch (connection.config.engine) {
    case 'mysql':
      validateMysqlTools(connection.config)
      validateMysqlSchema(name)
      return { label: 'MySQL SQL dump', extension: 'sql' }
    case 'postgres':
      return { label: 'PostgreSQL archive', extension: 'dump' }
    default:
      mongoDatabaseName(name)
      return { label: 'MongoDB archive', extension: 'archive' }
  }
}
async function saveDatabaseDump(connection: Session, name: string, options?: MysqlBackupOptions) {
  const format = transferFormat(connection, name)
  const filename = name.replace(/[^a-z0-9_.-]+/gi, '_').slice(0, 64) || 'database'
  const { filePath: path } = await dialog.showSaveDialog(main, {
    title: 'Export ' + name,
    defaultPath: filename + '-backup.' + format.extension,
    filters: [{ name: format.label, extensions: [format.extension] }],
  })
  if (!path) return null
  if (active !== connection) throw Error('Connection changed')
  if (format.extension === 'sql') sqlExtension(path)
  const bytes = await connection.runExternal((port, signal) =>
    format.extension === 'sql'
      ? backupMysql(
          connection.config, port, path,
          options ?? { schema: name, contents: 'structure-data', routines: true, events: true },
          signal, /mariadb/i.test(String(connection.info.version)),
        )
      : backupRemote(connection.config, port, name, path, signal),
  )
  return { path, bytes }
}
async function loadDatabaseDump(connection: Session, name: string, sourceDatabase?: string) {
  if (connection.config.readOnly) throw Error('This connection is read only')
  const format = transferFormat(connection, name)
  const sql = format.extension === 'sql'
  if (format.extension === 'archive' && sourceDatabase !== undefined) mongoDatabaseName(sourceDatabase)
  const choice = await dialog.showOpenDialog(main, {
    title: 'Choose a ' + format.label,
    properties: ['openFile'],
    filters: [{ name: format.label, extensions: [format.extension] }],
  })
  const path = choice.filePaths[0]
  if (!path) return null
  if (active !== connection) throw Error('Connection changed')
  if (sql) sqlExtension(path)
  if (!(await stat(path)).isFile()) throw Error('Choose a regular backup file')
  const source = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const initial = await source.stat()
    if (!initial.isFile() || !initial.size) throw Error('Choose a non-empty backup file')
    const destination = connection.config.host + ' / ' + name
    const answer = await dialog.showMessageBox(main, {
      type: 'warning',
      title: 'Import database backup',
      message: 'Import ' + basename(path) + ' into ' + destination + '?',
      detail: sql
        ? 'The dump can select other databases or overwrite data. Statements applied before a failure can remain committed.'
        : format.extension === 'archive'
          ? 'Collections from ' + (sourceDatabase || name) + ' will be restored. Documents written before a failure can remain in the target.'
          : 'Use a trusted archive and an empty target database for a full restore.',
      buttons: ['Cancel', 'Import backup'],
      defaultId: 0,
      cancelId: 0,
    })
    if (answer.response !== 1) return null
    if (active !== connection) throw Error('Connection changed')
    const latest = await source.stat()
    if (latest.size !== initial.size || latest.mtimeMs !== initial.mtimeMs || latest.ctimeMs !== initial.ctimeMs)
      throw Error('The backup file changed. Choose the file again.')
    try {
      await connection.runExternal((port, signal) =>
        sql
          ? restoreMysql(connection.config, port, source, name, signal, /mariadb/i.test(String(connection.info.version)))
          : restoreRemote(connection.config, port, name, source, sourceDatabase, signal),
      )
    } catch (error) {
      if (sql) throw Error((error as Error).message + '\nStatements already applied may remain committed.')
      throw error
    }
    return path
  } finally {
    await source.close()
  }
}
function native(engine: 'mongodb' | 'redis') {
  const connection = current()
  if (connection.config.engine !== engine)
    throw Error('Connect to ' + (engine === 'mongodb' ? 'MongoDB' : 'Redis') + ' first')
  return connection
}
function deliver(path: string) {
  if (!path) return
  pending = path
  if (ready && main && !main.isDestroyed()) {
    main.webContents.send('studio:openFile', pending)
    pending = ''
  }
}
function findPath(argv: string[], cwd: string) {
  for (const arg of argv) {
    let path: string
    try {
      path = arg.startsWith('file:') ? fileURLToPath(arg) : resolve(cwd, arg)
    } catch {
      continue
    }
    if (/\.(sqlite3?|db)$/i.test(path) && existsSync(path)) return path
  }
  return ''
}
async function connect(config: Config, test: boolean) {
  const sql = isSqlEngine(config.engine)
  if (!sql && config.engine !== 'mongodb' && config.engine !== 'redis')
    throw Error('Unsupported database engine')
  if (config.engine === 'sqlite' && !config.database.trim()) throw Error('Enter a SQLite file path')
  if (config.engine !== 'sqlite' && !config.host.trim()) throw Error('Enter a hostname')
  if (
    config.engine === 'redis' &&
    (!/^\d+$/.test(config.database || '0') || !Number.isSafeInteger(Number(config.database || '0')))
  )
    throw Error('Enter a non-negative Redis database number')
  if (config.engine === 'mongodb' && config.ssh.enabled)
    throw Error('MongoDB connections require a direct network connection')
  if (!test) checkConnectionSwitch()
  const generation = test ? connectionGeneration : ++connectionGeneration
  const next = new Session(config),
    start = performance.now()
  try {
    await next.open()
    if (!test) {
      if (generation !== connectionGeneration) throw Error('Connection superseded')
      checkConnectionSwitch()
      active?.close()
      active = next
      storage.recent(config.id)
      imports.clear()
    }
    return { version: String(next.info.version), latency: Math.round(performance.now() - start) }
  } finally {
    if (test || active !== next) next.close()
  }
}
function checkConnectionSwitch(disconnect = false) {
  if (!disconnect && active?.hasTransaction)
    throw Error('Commit or roll back the open transaction before switching connections')
  if (active?.hasExternalJob) throw Error('Wait for the database transfer to finish or stop it first')
  if (active?.busy === 'changeDatabase' || (!disconnect && active?.busy === 'query'))
    throw Error('Wait for the current operation')
}
const handlers: Omit<StudioApi, 'onOpenFile' | 'ready'> = {
  listConnections: async () => storage.list(),
  getConnection: async (id) => storage.get(id),
  saveConnection: async (config) => storage.save(config),
  removeConnection: async (id) => storage.remove(id),
  test: (config) => connect(config, true),
  connect: (config) => connect(config, false),
  disconnect: async () => {
    checkConnectionSwitch(true)
    connectionGeneration++
    active?.close()
    active = undefined
    imports.clear()
  },
  changeDatabase: async (change) => {
    const connection = databaseConnection()
    if (change.action === 'drop' && change.name === connection.config.database)
      throw Error('Close this database before dropping it')
    await connection.call('changeDatabase', { change })
  },
  exportDatabase: async (name) => (await saveDatabaseDump(databaseConnection(), name))?.path ?? null,
  importDatabase: (name, source) => loadDatabaseDump(databaseConnection(), name, source),
  cancelDatabaseTransfer: async () => databaseConnection().cancelExternal(),
  mongoDatabases: () => native('mongodb').call('mongoDatabases', {}),
  mongoCollections: (database) => native('mongodb').call('mongoCollections', { database }),
  mongoRun: (request) => native('mongodb').call('mongoRun', { request }),
  redisKeys: (pattern, cursor, pending) => native('redis').call('redisKeys', { pattern, cursor, pending }),
  redisDatabases: () => native('redis').call('redisDatabases', {}),
  redisValue: (key, offset, cursor) => native('redis').call('redisValue', { key, offset, cursor }),
  redisTtl: (key, seconds) => native('redis').call('redisTtl', { key, seconds }),
  redisCommand: (source) => native('redis').call('redisCommand', { source }),
  catalog: () => current().browse('catalog', {}),
  relationships: () => current().call('relationships', {}),
  listAccounts: () => current().call('listAccounts', {}),
  accountGrants: (account) => current().call('accountGrants', { account }),
  changeAccount: (request) => current().call('changeAccount', { request }),
  modelObjects: () => current().call('modelObjects', {}),
  reverseEngineer: (objects) => current().call('reverseEngineer', { objects }),
  openModel: async (kind) => {
    const sql = kind === 'sql'
    const choice = await dialog.showOpenDialog(main, {
      title: sql ? 'Import MySQL CREATE script' : 'Open Keeper schema model',
      properties: ['openFile'],
      filters: [
        sql
          ? { name: 'MySQL SQL script', extensions: ['sql'] }
          : { name: 'Keeper schema model', extensions: ['json'] },
      ],
    })
    const path = choice.filePaths[0]
    if (!path) return null
    const limit = 20 * 1024 * 1024
    if ((await stat(path)).size > limit) throw Error('Model and SQL files must be 20 MB or smaller')
    const source = await readFile(path, 'utf8')
    if (Buffer.byteLength(source, 'utf8') > limit) throw Error('Model and SQL files must be 20 MB or smaller')
    return sql ? importMySqlModel(source, basename(path, '.sql')) : validateModel(JSON.parse(source))
  },
  saveModel: async (value, kind) => {
    const model = validateModel(value)
    const sql = kind === 'sql'
    const source = sql ? modelSql(model) : JSON.stringify(model, null, 2) + '\n'
    const filename = model.name.replace(/[^a-z0-9._-]/gi, '_').slice(0, 90) || 'schema'
    const choice = await dialog.showSaveDialog(main, {
      title: sql ? 'Export CREATE statements' : 'Save Keeper schema model',
      defaultPath: filename + (sql ? '.sql' : '.keeper-model.json'),
      filters: [
        sql
          ? { name: 'SQL script', extensions: ['sql'] }
          : { name: 'Keeper schema model', extensions: ['json'] },
      ],
    })
    if (!choice.filePath) return false
    await writeFile(choice.filePath, source, { mode: 0o600 })
    return true
  },
  saveDiagram: async (png) => {
    if (
      !(png instanceof Uint8Array) ||
      png.length > 40 * 1024 * 1024 ||
      !Buffer.from(png.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ) {
      throw Error('Invalid diagram image')
    }
    const target = await dialog.showSaveDialog(main, {
      defaultPath: 'relationships.png',
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    })
    if (!target.filePath) return false
    await writeFile(target.filePath, png, { mode: 0o600 })
    return true
  },
  structure: (entity) => current().browse('structure', { entity }),
  query: async (queries, sql, tabId) => {
    const connection = current(),
      execution = await connection.call('query', { queries, tabId })
    try {
      storage.log(connection.config.name || connection.config.database, sql)
    } catch (error) {
      console.warn('Query history could not be written', error)
    }
    return execution
  },
  explain: (query) => current().call('explain', { query }),
  openScript: async () => {
    const choice = await dialog.showOpenDialog(main, { properties: ['openFile'], filters: scriptFilters })
    const selected = choice.filePaths[0]
    if (!selected) return null
    sqlExtension(selected)
    const path = await realpath(selected)
    sqlExtension(path)
    return loadScript(path)
  },
  reloadScript: (id) => loadScript(storage.scriptPath(id), id),
  saveScript: async (source, file) => {
    let path: string
    if (file) {
      path = storage.scriptPath(file.id)
      if (typeof file.revision !== 'string') throw Error('Open the SQL file again before saving')
    } else {
      const choice = await dialog.showSaveDialog(main, { defaultPath: 'query.sql', filters: scriptFilters })
      if (!choice.filePath) return null
      const selected = choice.filePath
      sqlExtension(selected)
      path = join(await realpath(dirname(selected)), basename(selected))
    }
    const { name, revision } = await saveScript(path, source, file?.revision)
    return { name, revision, path, id: file?.id || storage.rememberScript(path) }
  },
  cancel: (tabId) => current().cancel(tabId),
  page: (entity, filters) => current().browse('page', { ...filters, entity }),
  apply: (entity, changes, preview) => current().call('apply', { entity, changes, preview }),
  saved: async () => storage.saved(),
  saveQuery: async (q) => storage.saveQuery(q),
  removeQuery: async (id) => storage.removeQuery(id),
  history: async () => storage.history(),
  pick: async (kind) => {
    const filters =
      kind === 'sqlite'
        ? [
            { name: 'SQLite databases', extensions: ['sqlite', 'sqlite3', 'db'] },
            { name: 'All files', extensions: ['*'] },
          ]
        : kind === 'import'
          ? [{ name: 'CSV or JSON', extensions: ['csv', 'json'] }]
          : []
    const choice = await dialog.showOpenDialog(main, { properties: ['openFile'], filters })
    const file = choice.filePaths[0]
    if (file && kind === 'import') imports.add(file)
    return file
  },
  sample: (path) => {
    if (!imports.has(path)) throw Error('Choose the import file first')
    return current().call('sample', { path })
  },
  import: (path, entity, mapping) => {
    if (!imports.has(path)) throw Error('Choose the import file first')
    return current().call('import', { path, entity, mapping })
  },
  backupSqlite: async () => {
    const connection = current()
    if (connection.config.engine !== 'sqlite') throw Error('Select a SQLite database first')
    const target = await dialog.showSaveDialog(main, {
      title: 'Back up SQLite database',
      defaultPath: basename(connection.config.database, '.sqlite') + '-backup.sqlite',
      filters: [{ name: 'SQLite database', extensions: ['sqlite', 'db'] }],
    })
    if (!target.filePath) return null
    if (connection !== active) throw Error('Connection changed')
    await connection.call('backupSqlite', { path: target.filePath })
    return target.filePath
  },
  restoreSqlite: async () => {
    const connection = current()
    if (connection.config.engine !== 'sqlite') throw Error('Select a SQLite database first')
    const choice = await dialog.showOpenDialog(main, {
      title: 'Choose SQLite backup',
      properties: ['openFile'],
      filters: [{ name: 'SQLite database', extensions: ['sqlite', 'sqlite3', 'db'] }],
    })
    if (!choice.filePaths[0]) return null
    const target = await dialog.showSaveDialog(main, {
      title: 'Restore backup to a new database file',
      defaultPath: 'restored.sqlite',
      filters: [{ name: 'SQLite database', extensions: ['sqlite', 'db'] }],
    })
    if (!target.filePath) return null
    if (connection !== active) throw Error('Connection changed')
    if (existsSync(target.filePath)) throw Error('Choose a new file for the restored database')
    await connection.call('restoreSqlite', { source: choice.filePaths[0], path: target.filePath })
    return target.filePath
  },
  backupMysql: (options) => saveDatabaseDump(mysqlTransferConnection(), options.schema, options),
  restoreMysql: (schema) => loadDatabaseDump(mysqlTransferConnection(), schema),
  cancelMysqlTransfer: async () => mysqlConnection().cancelExternal(),
  mysqlServer: (section) => mysqlConnection().call('mysqlServer', { section }),
  queryToFile: async (query, format, table) => {
    const connection = current()
    const ext = formats[format]
    if (typeof ext !== 'string') throw Error('Unknown export format')
    const target = await dialog.showSaveDialog(main, {
      defaultPath: (table || 'query_result') + '.' + ext,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    })
    if (!target.filePath) return null
    if (connection !== active) throw Error('Connection changed')
    return connection.call('queryToFile', { query, format, table, path: target.filePath })
  },
  export: async (format, entity, result, table) => {
    const connection = current(),
      ext = formats[format]
    if (typeof ext !== 'string') throw Error('Unknown export format')
    const target = await dialog.showSaveDialog(main, {
      defaultPath: (entity?.name || table || 'query_result') + '.' + ext,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    })
    if (!target.filePath) return null
    if (connection !== active) throw Error('Connection changed')
    return connection.call('export', {
      path: target.filePath,
      format,
      entity: entity || (table ? { name: table, schema: '', kind: 'table' } : null),
      result,
    })
  },
}
function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return (
    main &&
    !main.isDestroyed() &&
    event.sender === main.webContents &&
    event.senderFrame === event.sender.mainFrame &&
    event.senderFrame?.url === rendererUrl
  )
}
function window() {
  const path = join(app.getPath('userData'), 'window.json')
  let bounds = { width: 1320, height: 850 }
  try {
    bounds = { ...bounds, ...JSON.parse(readFileSync(path, 'utf8')) }
  } catch {}
  main = new BrowserWindow({
    ...bounds,
    minWidth: 860,
    minHeight: 620,
    backgroundColor: '#14141d',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  main.webContents.on('will-navigate', (event) => event.preventDefault())
  main.on('close', () => writeFileSync(path, JSON.stringify(main.getNormalBounds())))
  void main.loadURL(rendererUrl)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  pending = findPath(process.argv, process.cwd())
  app.on('second-instance', (_event, argv, cwd) => {
    if (main) {
      if (main.isMinimized()) main.restore()
      main.focus()
    }
    deliver(findPath(argv, cwd))
  })
  app.whenReady().then(() => {
    const root = app.getPath('userData')
    mkdirSync(root, { recursive: true, mode: 0o700 })
    storage = new Storage(join(root, 'studio.db'))
    browserSession.defaultSession.setPermissionRequestHandler((_web, _permission, callback) =>
      callback(false),
    )
    Menu.setApplicationMenu(null)
    for (const op of Object.keys(operations) as (keyof Operations)[]) {
      const invoke = handlers[op] as (...args: any[]) => Promise<unknown>
      ipcMain.handle('studio:' + op, (event, ...args) => {
        if (!trusted(event)) throw Error('Untrusted window')
        return invoke(...args)
      })
    }
    ipcMain.on('studio:ready', (event) => {
      if (trusted(event)) {
        ready = true
        deliver(pending)
      }
    })
    window()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    active?.close()
    storage?.close()
  })
}
