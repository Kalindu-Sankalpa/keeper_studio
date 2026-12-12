import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { defaults } from '../../shared/types'
import { Database } from '../../electron/database'
import { copySqlite, exportFile, importFile, restoreSqlite } from '../../electron/io'
const entity = { schema: 'main', name: 'items', kind: 'table' }
let dir: string, db: Database
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'keeper-unit-'))
  db = new Database({ ...defaults(), database: join(dir, 'test.sqlite') })
  await db.open()
  await db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, note TEXT UNIQUE)')
  await db.exec('INSERT INTO items VALUES (1, ?)', ['alpha'])
})
afterEach(async () => {
  await db.close()
  await rm(dir, { recursive: true, force: true })
})
it('introspects SQLite and pages with a parameterized filter', async () => {
  expect(await db.entities()).toEqual([entity])
  expect((await db.structure(entity)).columns[0]).toMatchObject({ name: 'id', type: 'INTEGER', pk: 1 })
  expect(
    await db.page(entity, {
      page: 1,
      size: 25,
      count: true,
      field: 'note',
      op: 'LIKE',
      value: 'al%',
      sort: 'note',
    }),
  ).toMatchObject({ columns: ['id', 'note'], total: 1, rows: [{ id: 1, note: 'alpha' }] })
})
it('previews, applies, and rolls back staged mutations', async () => {
  const changes = [
    { type: 'update' as const, keys: { id: 1 }, changes: { note: 'beta' } },
    { type: 'insert' as const, keys: {}, changes: { id: 2, note: 'beta' } },
  ]
  expect(await db.apply(entity, changes, true)).toHaveLength(2)
  await expect(db.apply(entity, changes, false)).rejects.toThrow()
  expect((await db.exec('SELECT * FROM items')).rows).toEqual([{ id: 1, note: 'alpha' }])
  await db.apply(entity, [changes[0], { type: 'insert', keys: {}, changes: { id: 2, note: 'gamma' } }], false)
  await db.apply(entity, [{ type: 'delete', keys: { id: 1 }, changes: {} }], false)
  expect((await db.exec('SELECT * FROM items')).rows).toEqual([{ id: 2, note: 'gamma' }])
})
it('streams JSON into SQLite and exports CSV', async () => {
  const input = join(dir, 'data.json'),
    output = join(dir, 'data.csv')
  await writeFile(input, '[{"text":"b, b"},{"text":"c"}]')
  expect(await importFile(db, input, entity, { text: 'note' })).toBe(2)
  expect(
    await exportFile(db, output, 'csv', entity, ['id', 'note'], db.stream('SELECT * FROM items ORDER BY id')),
  ).toBe(3)
  expect(await readFile(output, 'utf8')).toBe('"id","note"\r\n"1","alpha"\r\n"2","b, b"\r\n"3","c"\r\n')
})
it('enforces read-only connections', async () => {
  const readOnly = new Database({ ...db.config, readOnly: true })
  await readOnly.open()
  try {
    await expect(readOnly.query([{ sql: 'SELECT * FROM items', params: [] }])).resolves.toHaveLength(1)
    await expect(readOnly.query([{ sql: 'DELETE FROM items', params: [] }])).rejects.toThrow(/read-only/i)
  } finally {
    await readOnly.close()
  }
})

it('preserves duplicate result columns and labels that already look like suffixes', async () => {
  const result = await db.exec('SELECT 1 AS value, 2 AS value, 3 AS "value (2)", 4 AS value')
  expect(result.columns).toEqual(['value', 'value (3)', 'value (2)', 'value (4)'])
  expect(result.rows).toEqual([{ value: 1, 'value (3)': 2, 'value (2)': 3, 'value (4)': 4 }])
})

it('rejects stale staged changes without overwriting the newer row', async () => {
  const before = (await db.exec('SELECT * FROM items')).rows[0]
  await db.exec('UPDATE items SET note=? WHERE id=?', ['other edit', 1])
  await expect(
    db.apply(
      entity,
      [{ type: 'update', keys: { id: 1 }, original: before, changes: { note: 'my edit' } }],
      false,
    ),
  ).rejects.toThrow(/Row changed/)
  expect((await db.exec('SELECT * FROM items')).rows).toEqual([{ id: 1, note: 'other edit' }])
  expect(db.transactionState()).toBe('idle')
})

it('binds compound filters and determines whether a second page exists', async () => {
  await db.exec('INSERT INTO items VALUES (2, ?), (3, NULL)', ['comma, inside'])
  const result = await db.page(entity, {
    page: 1,
    size: 25,
    mode: 'visual',
    combine: 'OR',
    count: true,
    rules: [
      { field: 'note', op: 'IN', value: '["comma, inside"]' },
      { field: 'note', op: 'IS NULL', value: '' },
    ],
  })
  expect(result).toMatchObject({
    total: 2,
    hasNext: false,
    rows: [
      { id: 2, note: 'comma, inside' },
      { id: 3, note: null },
    ],
  })
})

it('streams all rows even when an equivalent preview would be limited', async () => {
  const sql =
    'WITH RECURSIVE count(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM count WHERE n < ?) SELECT n,n AS n FROM count'
  expect((await db.exec(sql, [12], 5)).truncated).toBe(true)
  const count = await db.streamResult({ sql, params: [12] }, async (headers, rows) => {
    expect(headers).toEqual(['n', 'n (2)'])
    let seen = 0
    for await (const row of rows) expect(row).toEqual({ n: ++seen, 'n (2)': seen })
    return seen
  })
  expect(count).toBe(12)
})

it('keeps headers when a streamed result is empty', async () => {
  await db.streamResult({ sql: 'SELECT id FROM items WHERE 1=0', params: [] }, async (columns, result) => {
    expect(columns).toEqual(['id'])
    for await (const _row of result) throw Error('Expected no rows')
  })
})

it('backs up a live SQLite database and restores it to a new file', async () => {
  const output = join(dir, 'copy.sqlite'),
    restored = join(dir, 'restored.sqlite')
  await copySqlite(db.sqlite!, output, db.config.database)
  await restoreSqlite(output, restored)
  const restoredDb = new Database({ ...defaults(), database: restored, readOnly: true })
  await restoredDb.open()
  try {
    expect((await restoredDb.exec('SELECT * FROM items')).rows).toEqual([{ id: 1, note: 'alpha' }])
    await expect(restoreSqlite(output, restored)).rejects.toThrow(/already exists|EEXIST/)
  } finally {
    await restoredDb.close()
  }
})

it('distinguishes tables with the same name in attached SQLite schemas', async () => {
  await db.exec('ATTACH DATABASE ? AS auxiliary', [join(dir, 'other.sqlite')])
  await db.exec('CREATE TABLE auxiliary.items (external_id INT PRIMARY KEY)')
  const other = { schema: 'auxiliary', name: 'items', kind: 'table' }
  expect((await db.catalog()).entities).toEqual(expect.arrayContaining([entity, other]))
  expect((await db.structure(other)).columns.map((column) => column.name)).toEqual(['external_id'])
  expect(await db.primaryKeys(other)).toEqual(['external_id'])
})
