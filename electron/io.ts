import { createReadStream } from 'node:fs'
import { link, open, rename, stat, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { backup, DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { parse } from 'csv-parse'
import { pipeline } from 'node:stream/promises'
import streamArray from 'stream-json/streamers/stream-array.js'
import type { Row, Entity } from '../shared/types'
import { quote, tableName, mutation } from '../shared/sql'
import type { Database } from './database'
const json = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    typeof item === 'bigint'
      ? item.toString()
      : item instanceof Uint8Array
        ? { type: 'Buffer', data: Array.from(item) }
        : item,
  )
function boundValue(engine: string, value: unknown, columnType: string) {
  if (
    value &&
    typeof value === 'object' &&
    'type' in value &&
    value.type === 'Buffer' &&
    'data' in value &&
    Array.isArray(value.data) &&
    value.data.every((item) => Number.isInteger(item) && item >= 0 && item <= 255)
  ) {
    return Buffer.from(value.data)
  }
  if (value && typeof value === 'object' && (engine === 'sqlite' || /json/i.test(columnType)))
    return json(value)
  return value
}
const string = (v: any) => (v == null ? '' : typeof v === 'object' ? json(v) : String(v))
export async function* records(path: string): AsyncGenerator<Row> {
  const input = createReadStream(path)
  const csv = /\.csv$/i.test(path)
  const stream = csv
    ? parse({ columns: true, bom: true, skip_empty_lines: true })
    : streamArray.withParserAsStream()
  const completion = pipeline(input, stream).catch((error) => {
    if (!stream.destroyed) stream.destroy(error)
  })
  try {
    for await (const record of stream) {
      const row = csv ? record : record.value
      if (!row || typeof row !== 'object' || Array.isArray(row))
        throw Error('Expected objects in the input array')
      yield row
    }
  } finally {
    input.destroy()
    stream.destroy()
    await completion
  }
}
export async function importFile(db: Database, path: string, e: Entity, mapping: Row) {
  if (db.config.readOnly) throw Error('Connection is read-only')
  const columns = new Map<string, string>(
    (await db.structure(e)).columns.filter((c) => !c.hidden).map((c) => [c.name, c.type]),
  )
  const entries = Object.entries(mapping).filter(([, target]) => target)
  if (
    !entries.length ||
    entries.some(([, target]) => !columns.has(target)) ||
    new Set(entries.map((x) => x[1])).size !== entries.length
  )
    throw Error('Select unique destination columns')
  await db.requireTransactionalTable(e)
  return db.transaction(async () => {
    let count = 0
    for await (const row of records(path)) {
      const changes = Object.fromEntries(
        entries.map(([k, v]) => [
          v,
          boundValue(db.engine, Object.hasOwn(row, k) ? (row[k] ?? null) : null, columns.get(v) || ''),
        ]),
      )
      const q = mutation(db.engine, e, { type: 'insert', keys: {}, changes })
      await db.exec(q.sql, q.params)
      count++
    }
    return count
  })
}
export async function exportFile(
  db: Database,
  path: string,
  format: string,
  e: Entity,
  columns: string[],
  rows: AsyncIterable<Row> | Iterable<Row>,
) {
  if (db.sqlite) {
    const databases = (await db.exec('PRAGMA database_list')).rows
    for (const database of databases) if (database.file) await preventOverwrite(database.file, path)
  }
  const temp = path + '.' + randomUUID() + '.tmp',
    file = await open(temp, 'wx', 0o600)
  const csv = (v: any) => '"' + string(v).replaceAll('"', '""') + '"'
  const md = (v: any) => string(v).replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('\n', '<br>')
  const literal = (v: any) => {
    if (v == null) return 'NULL'
    if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'bigint') return String(v)
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
    if (v instanceof Uint8Array) {
      const hex = Buffer.from(v).toString('hex')
      return db.pg ? "decode('" + hex + "','hex')" : "X'" + hex + "'"
    }
    let s = string(v).replaceAll("'", "''")
    if (db.my) s = s.replaceAll('\\', '\\\\')
    return "'" + s + "'"
  }
  let count = 0,
    chunk = ''
  async function append(s: string) {
    chunk += s
    if (chunk.length > 65536) {
      await file.writeFile(chunk)
      chunk = ''
    }
  }
  try {
    if (format === 'json') await append('[')
    if (format === 'csv') await append(columns.map(csv).join(',') + '\r\n')
    if (format === 'md')
      await append(
        '| ' + columns.map(md).join(' | ') + ' |\n| ' + columns.map(() => '---').join(' | ') + ' |\n',
      )
    for await (const row of rows) {
      const vals = columns.map((k) => row[k])
      switch (format) {
        case 'json':
          await append((count ? ',\n' : '\n') + json(row))
          break
        case 'ndjson':
          await append(json(row) + '\n')
          break
        case 'md':
          await append('| ' + vals.map(md).join(' | ') + ' |\n')
          break
        case 'csv':
          await append(vals.map(csv).join(',') + '\r\n')
          break
        case 'sql':
          await append(
            'INSERT INTO ' +
              tableName(db.engine, e) +
              ' (' +
              columns.map((k) => quote(db.engine, k)).join(', ') +
              ') VALUES (' +
              vals.map(literal).join(', ') +
              ');\n',
          )
          break
        default:
          throw Error('Unknown export format')
      }
      count++
    }
    if (format === 'json') await append('\n]\n')
    await file.writeFile(chunk)
    await file.close()
    await rename(temp, path)
    return count
  } catch (err) {
    await file.close().catch(() => {})
    await unlink(temp).catch(() => {})
    throw err
  }
}

async function preventOverwrite(sourcePath: string, path: string) {
  if (sourcePath && sourcePath !== ':memory:') {
    const from = await stat(sourcePath)
    const to = await stat(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
      return undefined
    })
    if (resolve(sourcePath) === resolve(path) || (to?.dev === from.dev && to.ino === from.ino)) {
      throw Error('Choose a destination other than the source database')
    }
  }
}

export async function copySqlite(source: DatabaseSync, path: string, sourcePath: string, replace = true) {
  await preventOverwrite(sourcePath, path)
  const temp = path + '.' + randomUUID() + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  await file.close()
  try {
    const pages = await backup(source, temp)
    if (replace) await rename(temp, path)
    else {
      await link(temp, path)
      await unlink(temp)
    }
    return pages
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

export async function restoreSqlite(sourcePath: string, path: string) {
  const source = new DatabaseSync(sourcePath, { readOnly: true })
  try {
    const check = source.prepare('PRAGMA quick_check').all()
    if (check.length !== 1 || Object.values(check[0])[0] !== 'ok')
      throw Error('The selected SQLite backup failed integrity validation')
    return await copySqlite(source, path, sourcePath, false)
  } finally {
    source.close()
  }
}
