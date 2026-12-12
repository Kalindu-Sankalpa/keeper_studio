import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaults, parseUrl } from '../../shared/types'
import { redisCommand } from '../../shared/native'
import type { ModelObject, SchemaModel } from '../../shared/model'
import { compareSchemas } from '../../shared/schemaCompare'
import { Database } from '../../electron/database'
import { explain } from '../../electron/explain'
import { readScript, saveScript } from '../../electron/scripts'

describe('developer workspace utilities', () => {
  it('imports native database endpoints and keeps Redis console arguments intact', () => {
    expect(parseUrl('rediss://keeper:pass@[::1]/2')).toMatchObject({
      engine: 'redis',
      database: '2',
      host: '::1',
      port: 6379,
      ssl: { enabled: true },
    })
    expect(parseUrl('mongodb+srv://user:pass@cluster.example.test/app?authSource=admin')).toMatchObject({
      engine: 'mongodb',
      database: 'app',
      mongo: { srv: true, authDatabase: 'admin' },
      ssl: { enabled: true },
    })
    expect(redisCommand('["get","key with spaces"]', true)).toEqual(['GET', 'key with spaces'])
    expect(() => redisCommand('["SET","key","value"]', true)).toThrow('read only')
    expect(() => redisCommand('["SELECT","1"]', false)).toThrow('unavailable')
  })
  it('preserves the SQL file encoding and refuses an outside edit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'keeper-script-'))
    const path = join(dir, 'test.sql')
    try {
      await writeFile(path, '\ufeffSELECT 1;\r\n')
      const opened = await readScript(path)
      expect(opened.sql).toBe('SELECT 1;\n')
      const saved = await saveScript(path, 'SELECT 2;\n', opened.revision)
      expect(await readFile(path, 'utf8')).toBe('\ufeffSELECT 2;\r\n')
      await writeFile(path, 'SELECT 3;\n')
      await expect(saveScript(path, 'SELECT 4;\n', saved.revision)).rejects.toThrow('changed on disk')
      expect(await readFile(path, 'utf8')).toBe('SELECT 3;\n')
      await writeFile(path, Buffer.from([0xff]))
      await expect(readScript(path)).rejects.toThrow('UTF-8')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('shows a parameterized SQLite plan without running a write', async () => {
    const db = new Database({ ...defaults(), database: ':memory:' })
    await db.open()
    try {
      await db.exec('CREATE TABLE items(id INTEGER PRIMARY KEY, quantity INTEGER)')
      await db.exec('INSERT INTO items VALUES(1, 2)')
      expect(await explain(db, { sql: 'UPDATE items SET quantity=100 WHERE id=?', params: [1] })).toContain(
        'SEARCH',
      )
      expect((await db.exec('SELECT quantity FROM items')).rows).toEqual([{ quantity: 2 }])
      await expect(explain(db, { sql: 'EXPLAIN ANALYZE SELECT 1', params: [] })).rejects.toThrow('Select one')
      await expect(explain(db, { sql: 'SELECT 1; DELETE FROM items', params: [] })).rejects.toThrow(
        'Select one',
      )
    } finally {
      await db.close()
    }
  })
  it('compares objects by kind and name and ignores volatile MySQL counters', () => {
    function model(schema: string, name: string, count: number): SchemaModel {
      const entity = { schema, name, kind: 'table' }
      const item: ModelObject = {
        entity,
        columns: [{ name: 'id', type: 'int' }],
        indexes: [],
        constraints: [],
        triggers: [],
        definitions: [
          'CREATE TABLE `' +
            name +
            '` (\n `id` int\n) ENGINE=InnoDB AUTO_INCREMENT=' +
            count +
            ' DEFAULT CHARSET=utf8mb4',
        ],
      }
      return {
        version: 1,
        name: schema,
        engine: 'mysql',
        objects: [item],
        relationships: [],
        positions: {},
        warnings: [],
      }
    }
    const baseline = model('dev', 'inventory', 1)
    const target = model('staging', 'inventory', 25)
    expect(compareSchemas(baseline, target, 'dev', 'staging')).toEqual([])
    target.objects[0].columns[0].type = 'bigint'
    target.objects.push(model('staging', 'users', 1).objects[0])
    expect(
      compareSchemas(baseline, target, 'dev', 'staging').map((item) => [
        item.type,
        item.groups.map((group) => group.name),
      ]),
    ).toEqual([
      ['Changed', ['Columns']],
      ['Added', []],
    ])
  })
})
