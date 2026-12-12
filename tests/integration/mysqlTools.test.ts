import { randomUUID } from 'node:crypto'
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseUrl } from '../../shared/types'
import { Database } from '../../electron/database'
import { backupMysql, restoreMysql, validateMysqlTools } from '../../electron/mysqlBackup'
import { mysqlServer } from '../../electron/mysqlServer'

const uri = process.env.KEEPER_TEST_MYSQL_ADMIN

it.skipIf(!uri)(
  'streams a restorable MySQL dump with binary values and preserves prior backups on failure',
  async () => {
    const config = parseUrl(uri!)
    if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') config.ssl.rejectUnauthorized = false
    const db = new Database(config)
    const tag = randomUUID().replaceAll('-', '')
    const source = 'keeper_source_' + tag
    const target = 'keeper_target_' + tag
    const dir = await mkdtemp(join(tmpdir(), 'keeper-dump-test-'))
    const path = join(dir, 'backup.sql')
    const signal = new AbortController().signal
    const options = { schema: source, contents: 'structure-data', routines: true, events: false } as const
    try {
      await db.open()
      await db.exec('CREATE DATABASE ' + source)
      await db.exec('CREATE DATABASE ' + target)
      await db.exec('USE ' + source)
      await db.exec('CREATE TABLE entries (id INTEGER PRIMARY KEY, payload VARBINARY(4))')
      await db.exec("INSERT INTO entries VALUES(1, X'00FF')")
      await db.exec('CREATE VIEW entry_view AS SELECT id FROM entries')
      await db.exec('CREATE PROCEDURE entry_count() BEGIN SELECT COUNT(*) FROM entries; END')
      const size = await backupMysql(config, undefined, path, options, signal)
      const full = await readFile(path, 'utf8')
      expect(size).toBeGreaterThan(100)
      expect((await stat(path)).mode & 0o777).toEqual(0o600)
      expect(full).toContain('0x00FF')
      expect(full).toContain('entry_count')
      await expect(
        backupMysql(config, undefined, path, { ...options, schema: source + 'x' }, signal),
      ).rejects.toThrow(/mysqldump/)
      expect(await readFile(path, 'utf8')).toBe(full)

      const handle = await open(path, 'r')
      try {
        await expect(
          restoreMysql({ ...config, readOnly: true }, undefined, handle, target, signal),
        ).rejects.toThrow('read only')
        await restoreMysql(config, undefined, handle, target, signal)
      } finally {
        await handle.close()
      }
      expect((await db.exec('SELECT id, HEX(payload) AS payload FROM ' + target + '.entries')).rows).toEqual([
        { id: 1, payload: '00FF' },
      ])
      expect((await db.exec('SELECT id FROM ' + target + '.entry_view')).rows).toEqual([{ id: 1 }])
      expect((await db.exec('SHOW CREATE PROCEDURE ' + target + '.entry_count')).rows).toHaveLength(1)

      const structure = join(dir, 'structure.sql')
      await backupMysql(config, undefined, structure, { ...options, contents: 'structure' }, signal)
      expect(await readFile(structure, 'utf8')).toContain('CREATE TABLE')
      expect(await readFile(structure, 'utf8')).not.toContain('INSERT INTO')
      const data = join(dir, 'data.sql')
      await writeFile(data, 'old')
      await backupMysql(config, undefined, data, { ...options, contents: 'data' }, signal)
      expect(await readFile(data, 'utf8')).toContain('INSERT INTO')
      expect(await readFile(data, 'utf8')).not.toContain('CREATE TABLE')
      expect(await readFile(data, 'utf8')).not.toContain('entry_count')
      expect(() =>
        validateMysqlTools({
          ...config,
          ssl: { ...config.ssl, enabled: true, rejectUnauthorized: true },
          ssh: { ...config.ssh, enabled: true },
        }),
      ).toThrow('direct connection')
    } finally {
      if (db.my) {
        await db.exec('DROP DATABASE IF EXISTS ' + source).catch(() => {})
        await db.exec('DROP DATABASE IF EXISTS ' + target).catch(() => {})
        await db.close()
      }
      await rm(dir, { recursive: true, force: true })
    }
  },
  30000,
)

it.skipIf(!uri)(
  'reads process, status, variables and performance diagnostics on a read-only profile',
  async () => {
    const config = parseUrl(uri!)
    if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') config.ssl.rejectUnauthorized = false
    const db = new Database({ ...config, readOnly: true })
    await db.open()
    try {
      expect((await mysqlServer(db, 'overview')).result.rows).toEqual(
        expect.arrayContaining([expect.objectContaining({ Variable_name: 'Uptime' })]),
      )
      expect((await mysqlServer(db, 'sessions')).result.columns).toContain('Command')
      expect((await mysqlServer(db, 'variables')).result.rows).toEqual(
        expect.arrayContaining([expect.objectContaining({ Variable_name: 'max_connections' })]),
      )
      expect((await mysqlServer(db, 'statements')).result.columns).toContain('Total seconds')
    } finally {
      await db.close()
    }
  },
)
