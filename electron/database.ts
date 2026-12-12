import type { CompletionTable } from '../shared/completion'
import type { DatabaseChange } from '../shared/api'
import { databaseName } from '../shared/databases'
import { DatabaseSync } from 'node:sqlite'
import { Client } from 'pg'
import QueryStream from 'pg-query-stream'
import mysql from 'mysql2'
import { readFileSync } from 'node:fs'
import { Socket, connect as connectSocket } from 'node:net'
import { isDeepStrictEqual } from 'node:util'
import { visualWhere } from '../shared/filters'
import { decodeRow, resultSet, uniqueColumns } from './results'
import { performance } from 'node:perf_hooks'
import { mutation, quote, marker, tableName, scan } from '../shared/sql'
import {
  sqlEngine,
  type Config,
  type Entity,
  type Mutation,
  type Result,
  type Row,
  type Query,
} from '../shared/types'
export class Database {
  sqlite?: DatabaseSync
  pg?: Client
  private postgresDatabase = ''
  my?: mysql.Connection
  constructor(
    readonly config: Config,
    private forwardPort?: number,
  ) {}
  get engine() {
    return sqlEngine(this.config.engine)
  }
  async open(excludeDatabase?: string) {
    const c = this.config
    if (this.engine === 'sqlite') {
      this.sqlite = new DatabaseSync(c.database, {
        readOnly: c.readOnly,
        enableForeignKeyConstraints: true,
        timeout: 5000,
      })
      return
    }
    const ssl = c.ssl.enabled
      ? {
          rejectUnauthorized: c.ssl.rejectUnauthorized,
          verifyIdentity: c.ssl.rejectUnauthorized,
          ...Object.fromEntries(
            ['ca', 'cert', 'key']
              .filter((k) => c.ssl[k as 'ca'])
              .map((k) => [k, readFileSync(c.ssl[k as 'ca'])]),
          ),
        }
      : undefined
    const opts = {
      host: c.host,
      port: c.port,
      user: c.username,
      password: c.password,
      database: c.database || undefined,
      ssl,
    }
    if (c.engine === 'postgres') {
      const stream = this.forwardPort
        ? () => {
            const socket = new Socket(),
              connect = socket.connect.bind(socket)
            socket.connect = () => connect(this.forwardPort!, '127.0.0.1')
            return socket
          }
        : undefined
      // PostgreSQL requires a database in its startup packet, including for server administration.
      const candidates = c.database
        ? [c.database]
        : [...new Set(['postgres', c.maintenanceDatabase, 'template1', c.username].filter(Boolean))]
      let failure: unknown
      for (const database of candidates) {
        if (database === excludeDatabase) continue
        const client = new Client({ ...opts, database, stream, connectionTimeoutMillis: 15000 })
        try {
          await client.connect()
          this.pg = client
          this.postgresDatabase = client.database || ''
          return
        } catch (error) {
          await client.end().catch(() => {})
          if (c.database || !['3D000', '42501', '28000'].includes((error as { code: string }).code))
            throw error
          failure = error
        }
      }
      throw failure || Error('Connect to another PostgreSQL database before dropping this one')
    } else {
      const stream = this.forwardPort ? () => connectSocket(this.forwardPort!, '127.0.0.1') : undefined
      this.my = mysql.createConnection({
        ...opts,
        stream,
        connectTimeout: 15000,
        supportBigNumbers: true,
        bigNumberStrings: true,
        dateStrings: true,
      })
      await this.my.promise().connect()
    }
  }
  async close() {
    this.sqlite?.close()
    await this.pg?.end()
    await this.my?.promise().end()
  }
  async exec(sql: string, params: any[] = [], limit = Infinity): Promise<Result> {
    return (await this.execute(sql, params, limit))[0]
  }
  async execute(sql: string, params: any[] = [], limit = Infinity): Promise<Result[]> {
    const start = performance.now()
    const elapsed = () => Math.round(performance.now() - start)
    if (this.sqlite) {
      const statement = this.sqlite.prepare(sql)
      const bound = params.map((value) => (typeof value === 'boolean' ? Number(value) : value))
      statement.setReadBigInts(true)
      statement.setReturnArrays(true)
      const names = statement.columns().map((column) => column.name)
      if (!names.length) return [resultSet([], [], Number(statement.run(...bound).changes), limit, elapsed())]
      const rows: unknown[][] = []
      for (const row of statement.iterate(...bound) as unknown as Iterable<unknown[]>) {
        rows.push(row)
        if (rows.length > limit) break
      }
      return [resultSet(names, rows, 0, limit, elapsed())]
    }
    if (this.pg) {
      const result = await this.pg.query({
        text: sql,
        values: params,
        queryMode: 'extended',
        rowMode: 'array',
      } as import('pg').QueryArrayConfig)
      return [
        resultSet(
          result.fields.map((field) => field.name),
          result.rows,
          result.command === 'SELECT' ? 0 : result.rowCount || 0,
          limit,
          elapsed(),
        ),
      ]
    }
    const connection = this.my!.promise()
    const options = { sql, rowsAsArray: true }
    const [rows, fields] = await (params.length
      ? connection.execute(options, params)
      : connection.query(options))
    const mysqlResults = (rows: unknown, columns: { name: string }[] | undefined) =>
      Array.isArray(rows)
        ? resultSet(
            (columns || []).map((field) => field.name),
            rows as unknown[][],
            0,
            limit,
            elapsed(),
          )
        : resultSet([], [], (rows as mysql.ResultSetHeader).affectedRows || 0, limit, elapsed())
    const metadata = fields as unknown as ({ name: string }[] | undefined)[]
    if (Array.isArray(rows) && fields?.length && (Array.isArray(fields[0]) || fields[0] === undefined)) {
      return rows.map((group, index) => mysqlResults(group, metadata[index]))
    }
    return [mysqlResults(rows, fields)]
  }
  async *stream(sql: string, params: any[] = []) {
    if (this.sqlite) {
      const statement = this.sqlite.prepare(sql)
      statement.setReadBigInts(true)
      yield* statement.iterate(
        ...params.map((value) => (typeof value === 'boolean' ? Number(value) : value)),
      ) as Iterable<Row>
      return
    }
    const source = this.pg
      ? this.pg.query(new QueryStream(sql, params))
      : (params.length ? this.my!.execute(sql, params) : this.my!.query(sql)).stream()
    for await (const row of source) yield row as Row
  }
  async streamResult<T>(query: Query, write: (columns: string[], rows: AsyncIterable<Row>) => Promise<T>) {
    const { sql, params } = query
    const first = scan(sql, this.engine).words[0]?.value
    if (!first || !['SELECT', 'WITH', 'VALUES'].includes(first))
      throw Error('Run to file requires one read query')
    return this.readOnlyOperation(async () => {
      if (this.sqlite) {
        const statement = this.sqlite.prepare(sql)
        statement.setReadBigInts(true)
        statement.setReturnArrays(true)
        const labels = uniqueColumns(statement.columns().map((column) => column.name))
        if (!labels.length) throw Error('The query has no result columns')
        const values = params.map((value) => (typeof value === 'boolean' ? Number(value) : value))
        const rows = statement.iterate(...values) as unknown as Iterable<unknown[]>
        async function* decoded() {
          for (const row of rows) yield decodeRow(labels, row)
        }
        return write(labels, decoded())
      }
      let names: string[] = []
      let source: NodeJS.ReadableStream
      if (this.pg) {
        const cursor = new QueryStream(sql, params, { rowMode: 'array' })
        source = this.pg.query(cursor)
        const stream = source[Symbol.asyncIterator]()
        try {
          const head = await stream.next()
          const labels = uniqueColumns(cursor._result.fields.map((field) => field.name))
          if (!labels.length) throw Error('The query has no result columns')
          async function* decoded() {
            if (!head.done) yield decodeRow(labels, head.value as unknown as unknown[])
            for (let next = await stream.next(); !next.done; next = await stream.next()) {
              yield decodeRow(labels, next.value as unknown as unknown[])
            }
          }
          return await write(labels, decoded())
        } finally {
          await stream.return?.()
        }
      }
      const options = { sql, rowsAsArray: true }
      const command = params.length ? this.my!.execute(options, params) : this.my!.query(options)
      command.on('fields', (fields: mysql.FieldPacket[]) => {
        names = fields.map((field) => field.name)
      })
      source = command.stream()
      const stream = source[Symbol.asyncIterator]()
      try {
        const head = await stream.next()
        const labels = uniqueColumns(names)
        if (!labels.length) throw Error('The query has no result columns')
        async function* decoded() {
          if (!head.done) yield decodeRow(labels, head.value as unknown as unknown[])
          for (let next = await stream.next(); !next.done; next = await stream.next()) {
            yield decodeRow(labels, next.value as unknown as unknown[])
          }
        }
        return await write(labels, decoded())
      } finally {
        await stream.return?.()
      }
    }, true)
  }
  transactionState(): 'idle' | 'open' | 'failed' {
    if (this.sqlite) return this.sqlite.isTransaction ? 'open' : 'idle'
    if (this.pg) {
      const status = (this.pg as Client & { getTransactionStatus(): string }).getTransactionStatus()
      return status === 'E' ? 'failed' : status === 'T' ? 'open' : 'idle'
    }
    const status = (this.my as mysql.Connection & { serverStatus: number }).serverStatus
    return status & 1 || !(status & 2) ? 'open' : 'idle'
  }
  async transaction<T>(fn: () => Promise<T>) {
    if (this.transactionState() !== 'idle') throw Error('Finish the current transaction first')
    await this.exec(this.sqlite ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const result = await fn()
      await this.exec('COMMIT')
      return result
    } catch (e) {
      if (this.transactionState() !== 'idle') await this.exec('ROLLBACK').catch(() => {})
      throw e
    }
  }
  async query(queries: Query[], out: Result[] = []) {
    const run = async () => {
      for (const q of queries) out.push(...(await this.execute(q.sql, q.params, 10000)))
      return out
    }
    if (!this.config.readOnly) return run()
    if (
      queries.some(
        (q) =>
          !/^\s*(SELECT|WITH|VALUES|EXPLAIN)\b/i.test(
            q.sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, ''),
          ),
      )
    )
      throw Error('Read-only mode allows read queries only')
    return this.readOnlyOperation(run)
  }
  async sqliteSchemas() {
    return (await this.exec('PRAGMA database_list')).rows.map((row) => String(row.name))
  }
  async entities() {
    if (this.sqlite) {
      const entities: Row[] = []
      for (const schema of await this.sqliteSchemas()) {
        const source = quote('sqlite', schema) + '.sqlite_schema'
        const result = await this.exec(
          'SELECT name, ? AS schema, type AS kind FROM ' +
            source +
            " WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*' ORDER BY type,name",
          [schema],
        )
        entities.push(...result.rows)
      }
      return entities
    }
    const sql = this.pg
      ? "SELECT table_name AS name,table_schema AS schema,CASE WHEN table_type='VIEW' THEN 'view' ELSE 'table' END AS kind FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') UNION SELECT routine_name,routine_schema,'routine' FROM information_schema.routines WHERE routine_schema NOT IN ('pg_catalog','information_schema')"
      : "SELECT TABLE_NAME AS name,TABLE_SCHEMA AS `schema`,IF(TABLE_TYPE='VIEW','view','table') AS kind FROM information_schema.tables WHERE table_schema=DATABASE() UNION SELECT ROUTINE_NAME,ROUTINE_SCHEMA,'routine' FROM information_schema.routines WHERE routine_schema=DATABASE()"
    return (await this.exec(sql + ' ORDER BY 3,1')).rows
  }
  async listDatabases() {
    if (this.sqlite) return this.sqliteSchemas()
    const sql = this.pg
      ? "SELECT datname FROM pg_database WHERE datallowconn AND has_database_privilege(datname, 'CONNECT') ORDER BY datname"
      : 'SHOW DATABASES'
    return (await this.exec(sql)).rows.map((row) => String(Object.values(row)[0]))
  }
  async changeDatabase(change: DatabaseChange) {
    if (this.config.readOnly) throw Error('This connection is read only')
    if (this.sqlite) throw Error('Open a server connection first')
    const { action, name } = change
    databaseName(name)
    if (action !== 'create' && action !== 'drop') throw Error('Unknown database operation')
    if (this.pg && Buffer.byteLength(name) > 63)
      throw Error('PostgreSQL database names can be at most 63 bytes')
    const sql = (action === 'create' ? 'CREATE DATABASE ' : 'DROP DATABASE ') + quote(this.engine, name)
    if (action === 'drop' && this.pg && name === this.postgresDatabase) {
      if (this.config.database) throw Error('Close this database before dropping it')
      // The worker must release the maintenance connection before PostgreSQL can drop its database.
      const replacement = new Database(this.config, this.forwardPort)
      await replacement.open(name)
      const previous = this.pg
      this.pg = replacement.pg
      this.postgresDatabase = replacement.postgresDatabase
      await previous.end()
    }
    await this.exec(sql)
  }
  async catalog() {
    if (this.pg && !this.config.database)
      return {
        entities: [],
        columns: {},
        completionTables: [],
        completionSchema: '',
        databases: await this.listDatabases(),
      }
    const completionSchema = this.my
      ? String((await this.exec('SELECT DATABASE() AS name')).rows[0]?.name || this.config.database)
      : this.pg
        ? String((await this.exec('SELECT current_schema() AS name')).rows[0]?.name || 'public')
        : 'main'
    const entities = await this.entities()
    const rows: Row[] = []
    if (this.sqlite) {
      for (const schema of await this.sqliteSchemas()) {
        const source = quote('sqlite', schema) + '.sqlite_schema'
        const result = await this.exec(
          'SELECT ? AS schema, s.name AS entity, c.name,c.type,c.pk FROM ' +
            source +
            " s JOIN pragma_table_xinfo(s.name, ?) c WHERE s.type IN ('table','view') AND s.name NOT GLOB 'sqlite_*' ORDER BY c.cid",
          [schema, schema],
        )
        rows.push(...result.rows)
      }
    } else {
      const result = await this.exec(
        this.pg
          ? "SELECT table_schema AS schema,table_name AS entity,column_name AS name,data_type AS type FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY ordinal_position"
          : "SELECT table_schema AS `schema`,table_name AS entity,column_name AS name,column_type AS type,column_key='PRI' AS pk FROM information_schema.columns WHERE table_schema=DATABASE() OR table_schema NOT IN ('information_schema','mysql','performance_schema','sys') ORDER BY table_schema, table_name, ordinal_position",
      )
      rows.push(...result.rows)
    }
    const completion = new Map<string, CompletionTable>()
    const columns: Record<string, Row[]> = Object.create(null)
    for (const column of rows) {
      const key = JSON.stringify([column.schema, column.entity])
      let table = completion.get(key)
      if (!table) {
        table = { schema: column.schema, name: column.entity, columns: [] }
        completion.set(key, table)
      }
      table.columns.push({ name: column.name, type: column.type })
      if (!this.my || column.schema === completionSchema) {
        ;(columns[column.schema + '.' + column.entity] ??= []).push(column)
      }
    }
    return {
      entities,
      columns,
      completionTables: [...completion.values()],
      completionSchema,
      databases: await this.listDatabases(),
    }
  }
  async structure(e: Entity) {
    const get = async (sql: string, params: any[] = []) => (await this.exec(sql, params)).rows
    if (this.sqlite) {
      const schema = e.schema || 'main'
      const argumentsForTable = [e.name, schema]
      const col = await get(
        'SELECT name,type,"notnull" AS required,dflt_value AS default_value,pk,hidden FROM pragma_table_xinfo(?, ?)',
        argumentsForTable,
      )
      const indexes = await get('SELECT * FROM pragma_index_list(?, ?)', argumentsForTable)
      for (const index of indexes) {
        index.columns = (await get('SELECT name FROM pragma_index_info(?, ?)', [index.name, schema]))
          .map((column) => column.name)
          .join(', ')
      }
      const foreignKeys = await get('SELECT * FROM pragma_foreign_key_list(?, ?)', argumentsForTable)
      for (const column of col) column.fk = foreignKeys.some((key) => key.from === column.name)
      const source = quote('sqlite', schema) + '.sqlite_schema'
      const triggers = await get('SELECT name,sql FROM ' + source + " WHERE type='trigger' AND tbl_name=?", [
        e.name,
      ])
      return { columns: col, indexes, foreignKeys, triggers }
    }
    const p = this.pg ? '$1' : '?',
      q = this.pg ? '$2' : '?',
      args = [e.schema, e.name],
      condition = 'table_schema=' + p + ' AND table_name=' + q
    const constraints = await get(
      `SELECT k.column_name AS name,t.constraint_type AS kind FROM information_schema.table_constraints t JOIN information_schema.key_column_usage k ON k.constraint_name=t.constraint_name AND k.constraint_schema=t.constraint_schema AND k.table_name=t.table_name WHERE t.table_schema=${p} AND t.table_name=${q}`,
      args,
    )
    const columns = await get(
      'SELECT column_name AS name,' +
        (this.pg
          ? 'data_type AS type,character_maximum_length,numeric_precision,numeric_scale,datetime_precision,udt_schema,udt_name'
          : 'column_type AS type,extra,generation_expression') +
        ',is_nullable AS nullable,column_default AS default_value FROM information_schema.columns WHERE ' +
        condition +
        ' ORDER BY ordinal_position',
      args,
    )
    for (const c of columns) {
      c.pk = constraints.some((k) => k.name === c.name && k.kind === 'PRIMARY KEY')
      c.fk = constraints.some((k) => k.name === c.name && k.kind === 'FOREIGN KEY')
    }
    const indexes = await get(
      this.pg
        ? 'SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2'
        : 'SELECT index_name,column_name,seq_in_index,non_unique,index_type,sub_part,collation FROM information_schema.statistics WHERE ' +
            condition,
      args,
    )
    const triggers = await get(
      'SELECT trigger_name,event_manipulation,action_statement FROM information_schema.triggers WHERE event_object_schema=' +
        p +
        ' AND event_object_table=' +
        q,
      args,
    )
    const foreignKeys = await get(
      this.pg
        ? "SELECT conname,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE contype='f' AND n.nspname=$1 AND t.relname=$2"
        : 'SELECT constraint_name,column_name,referenced_table_schema,referenced_table_name,referenced_column_name FROM information_schema.key_column_usage WHERE ' +
            condition +
            ' AND referenced_table_name IS NOT NULL',
      args,
    )
    return { columns, indexes, foreignKeys, triggers }
  }
  select(e: Entity, r: Row) {
    const engine = this.engine
    let clause = ''
    let params: unknown[] = []
    if (r.mode === 'raw') {
      if (r.raw?.trim()) {
        if (scan(r.raw, engine).semis.length) throw Error('Enter a single WHERE expression')
        clause = ' WHERE (' + r.raw + ')'
      }
    } else {
      const visual = visualWhere(engine, r.rules || [r], r.combine)
      clause = visual.clause
      params = visual.params
    }
    const from = ' FROM ' + tableName(engine, e) + clause
    const sortFields = Array.from(new Set<string>([r.sort, ...(r.primaryKey || [])].filter(Boolean)))
    const order = sortFields.length
      ? ' ORDER BY ' +
        sortFields
          .map((field) => quote(engine, field) + (field === r.sort && r.desc ? ' DESC' : ' ASC'))
          .join(', ')
      : ''
    return { sql: 'SELECT *' + from + order, count: 'SELECT COUNT(*) AS n' + from, params }
  }
  async primaryKeys(entity: Entity): Promise<string[]> {
    if (this.sqlite) {
      return (
        await this.exec('SELECT name FROM pragma_table_xinfo(?, ?) WHERE pk > 0 ORDER BY pk', [
          entity.name,
          entity.schema || 'main',
        ])
      ).rows.map((row) => row.name)
    }
    const placeholders = this.pg ? ['$1', '$2'] : ['?', '?']
    const sql = `SELECT k.column_name AS name FROM information_schema.table_constraints AS t
      JOIN information_schema.key_column_usage AS k
        ON k.table_schema=t.table_schema AND k.table_name=t.table_name AND k.constraint_name=t.constraint_name
      WHERE t.constraint_type='PRIMARY KEY' AND t.table_schema=${placeholders[0]} AND t.table_name=${placeholders[1]}
      ORDER BY k.ordinal_position`
    return (await this.exec(sql, [entity.schema, entity.name])).rows.map((row) => row.name)
  }
  async requireTransactionalTable(entity: Entity) {
    if (!this.my) return
    const result = await this.exec(
      `SELECT e.TRANSACTIONS AS supported
      FROM information_schema.tables AS t JOIN information_schema.engines AS e ON e.ENGINE=t.ENGINE
      WHERE t.TABLE_SCHEMA=? AND t.TABLE_NAME=?`,
      [entity.schema, entity.name],
    )
    if (result.rows[0]?.supported !== 'YES')
      throw Error('The table storage engine does not support transactional edits')
  }
  async page(e: Entity, r: Row) {
    const primaryKey = await this.primaryKeys(e)
    const s = this.select(e, { ...r, primaryKey }),
      size = Number(r.size),
      page = Number(r.page)
    if (![25, 50, 100, 500].includes(size) || !Number.isSafeInteger(page) || page < 1)
      throw Error('Invalid page')
    const fetch = async () => {
      const offset = (page - 1) * size
      if (!Number.isSafeInteger(offset)) throw Error('Invalid page offset')
      const result = await this.exec(s.sql + ' LIMIT ' + (size + 1) + ' OFFSET ' + offset, s.params)
      const hasNext = result.rows.length > size
      const total = r.count ? Number((await this.exec(s.count, s.params)).rows[0].n) : null
      return { ...result, rows: result.rows.slice(0, size), total, hasNext }
    }
    return this.readOnlyOperation(fetch)
  }
  async readOnlyOperation<T>(read: () => Promise<T>, force = false): Promise<T> {
    if (!this.config.readOnly && !force) return read()
    if (this.sqlite) {
      const prior = this.sqlite.prepare('PRAGMA query_only').get()?.query_only
      this.sqlite.exec('PRAGMA query_only = ON')
      try {
        return await read()
      } finally {
        if (!prior) this.sqlite.exec('PRAGMA query_only = OFF')
      }
    }
    await this.exec('START TRANSACTION READ ONLY')
    try {
      return await read()
    } finally {
      await this.exec('ROLLBACK')
    }
  }
  async apply(e: Entity, changes: Mutation[], preview: boolean) {
    if (this.config.readOnly) throw Error('Connection is read-only')
    const columns = (await this.structure(e)).columns
    const keys = columns.filter((c) => c.pk).map((c) => c.name)
    const editable = new Set(columns.filter((c) => !c.hidden).map((c) => c.name))
    if (changes.some((m) => Object.keys(m.changes).some((key) => !editable.has(key)))) {
      throw Error('Changes include a missing or generated column')
    }
    for (const m of changes)
      if (
        m.type !== 'insert' &&
        (keys.length !== Object.keys(m.keys).length || !keys.every((k) => Object.hasOwn(m.keys, k)))
      )
        throw Error('A complete primary key is required')
    const queries = changes.map((m) => mutation(this.engine, e, m))
    if (!preview) await this.requireTransactionalTable(e)
    if (!preview)
      await this.transaction(async () => {
        for (const [index, q] of queries.entries()) {
          const change = changes[index]
          if (change.original && change.type !== 'insert') {
            const predicate = keys
              .map((key, i) => quote(this.engine, key) + ' = ' + marker(this.engine, i + 1))
              .join(' AND ')
            const lock = this.sqlite ? '' : ' FOR UPDATE'
            const response = await this.exec(
              'SELECT * FROM ' + tableName(this.engine, e) + ' WHERE ' + predicate + lock,
              keys.map((key) => change.keys[key]),
            )
            if (response.rows.length !== 1 || !isDeepStrictEqual(response.rows[0], change.original)) {
              throw Error('Row changed or missing. Refresh the table before applying changes.')
            }
          }
          if ((await this.exec(q.sql, q.params)).affected !== 1)
            throw Error('Row changed or missing. Refresh the table.')
        }
      })
    return queries
  }
}
