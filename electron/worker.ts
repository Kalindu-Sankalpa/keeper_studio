import { modelObjects, reverseEngineer } from './models'
import { accountGrants, changeAccount, listAccounts } from './accounts'
import { getRelationships } from './relationships'
import { Database } from './database'
import { MongoWorkspace } from './mongo'
import { RedisWorkspace } from './redis'
import { explain } from './explain'
import { mysqlServer } from './mysqlServer'
import { records, exportFile, importFile, copySqlite, restoreSqlite } from './io'
import { tableName } from '../shared/sql'
import type { Result, Row } from '../shared/types'
let db: Database
let mongo: MongoWorkspace
let redis: RedisWorkspace
async function dispatch(op: string, a: Row) {
  switch (op) {
    case 'open':
      if (a.config.engine === 'mongodb') {
        mongo = new MongoWorkspace(a.config)
        return mongo.open()
      }
      if (a.config.engine === 'redis') {
        redis = new RedisWorkspace(a.config, a.forwardPort)
        return redis.open()
      }
      db = new Database(a.config, a.forwardPort)
      await db.open()
      return (
        await db.exec(
          db.sqlite
            ? 'SELECT sqlite_version() AS version'
            : db.pg
              ? 'SELECT version() AS version,pg_backend_pid() AS pid'
              : 'SELECT version() AS version,connection_id() AS pid',
        )
      ).rows[0]
    case 'mongoDatabases':
      return mongo.databases()
    case 'changeDatabase':
      return mongo ? mongo.changeDatabase(a.change) : db.changeDatabase(a.change)
    case 'mongoCollections':
      return mongo.collections(a.database)
    case 'mongoRun':
      return mongo.run(a.request)
    case 'redisKeys':
      return redis.keys(a.pattern, a.cursor, a.pending)
    case 'redisDatabases':
      return redis.databases()
    case 'redisValue':
      return redis.value(a.key, a.offset, a.cursor)
    case 'redisTtl':
      return redis.ttl(a.key, a.seconds)
    case 'redisCommand':
      return redis.command(a.source)
    case 'serverCancel':
      return db.exec(
        db.pg ? 'SELECT pg_cancel_backend($1)' : 'KILL QUERY ' + Number(a.pid),
        db.pg ? [a.pid] : [],
      )
    case 'catalog':
      return db.catalog()
    case 'listAccounts':
      return listAccounts(db)
    case 'accountGrants':
      return accountGrants(db, a.account)
    case 'changeAccount':
      return changeAccount(db, a.request)
    case 'modelObjects':
      return modelObjects(db)
    case 'reverseEngineer':
      return reverseEngineer(db, a.objects)
    case 'relationships':
      return getRelationships(db)
    case 'structure':
      return db.structure(a.entity)
    case 'query': {
      const results: Result[] = []
      try {
        await db.query(a.queries, results)
        return { results, transaction: db.transactionState() }
      } catch (error) {
        return { results, error: (error as Error).message, transaction: db.transactionState() }
      }
    }
    case 'explain':
      return explain(db, a.query)
    case 'mysqlServer':
      return mysqlServer(db, a.section)
    case 'page':
      return db.page(a.entity, a)
    case 'apply':
      return db.apply(a.entity, a.changes, a.preview)
    case 'sample': {
      const sample = []
      for await (const row of records(a.path)) {
        sample.push(row)
        if (sample.length === 5) break
      }
      return sample
    }
    case 'import':
      return importFile(db, a.path, a.entity, a.mapping)
    case 'backupSqlite':
      if (!db.sqlite) throw Error('Native backup requires an active SQLite database')
      return copySqlite(db.sqlite, a.path, db.config.database)
    case 'restoreSqlite':
      if (!db.sqlite) throw Error('Native restore requires an active SQLite database')
      return restoreSqlite(a.source, a.path)
    case 'queryToFile': {
      const entity = { name: a.table || 'query_result', schema: '', kind: 'table' }
      return db.streamResult(a.query, (columns, rows) =>
        exportFile(db, a.path, a.format, entity, columns, rows),
      )
    }
    case 'export': {
      const e = a.entity || { name: 'query_result', schema: '', kind: 'table' }
      const columns = a.result ? a.result.columns : (await db.structure(e)).columns.map((c) => c.name)
      return db.readOnlyOperation(() =>
        exportFile(
          db,
          a.path,
          a.format,
          e,
          columns,
          a.result ? a.result.rows : db.stream('SELECT * FROM ' + tableName(db.engine, e)),
        ),
      )
    }
    case 'close':
      await db?.close()
      await mongo?.close()
      redis?.close()
      return true
    default:
      throw Error('Unknown database operation')
  }
}
process.on('message', async ({ id, op, args }: any) => {
  try {
    process.send?.({ id, result: await dispatch(op, args) })
  } catch (e) {
    process.send?.({ id, error: (e as Error).message })
  }
})
process.on('disconnect', () => process.exit())
