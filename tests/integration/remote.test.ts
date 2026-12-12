import { expect, it } from 'vitest'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { connect, type AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { Server, utils, type Connection } from 'ssh2'
import { defaults, parseUrl, type Config } from '../../shared/types'
import { getRelationships } from '../../electron/relationships'
import { Database } from '../../electron/database'
import { Session } from '../../electron/session'
import { tunnel } from '../../electron/tunnel'
const urls = [process.env.KEEPER_TEST_POSTGRES, process.env.KEEPER_TEST_MYSQL]
for (const [index, url] of urls.entries()) {
  it.skipIf(!url)(
    ['PostgreSQL', 'MySQL'][index] + ' introspects, updates, exports and cancels',
    async () => {
      const config = parseUrl(url!)
      if (index === 1 && process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1')
        config.ssl.rejectUnauthorized = false
      const db = new Database(config),
        name = 'items_' + randomUUID().replaceAll('-', ''),
        schema = index ? config.database : 'public'
      const entity = { schema, name, kind: 'table' }
      const qualified = index ? '`' + name + '`' : '"' + name + '"'
      await db.open()
      try {
        await db.exec('CREATE TABLE ' + qualified + ' (id INTEGER PRIMARY KEY, note VARCHAR(80) UNIQUE)')
        const related = qualified.slice(0, -1) + '_fk' + qualified.at(-1)
        await db.exec(
          'CREATE TABLE ' +
            related +
            ' (item_id INTEGER, FOREIGN KEY (item_id) REFERENCES ' +
            qualified +
            '(id))',
        )
        try {
          expect(await getRelationships(db)).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ to: entity, fromColumn: 'item_id', toColumn: 'id' }),
            ]),
          )
        } finally {
          await db.exec('DROP TABLE ' + related)
        }
        await db.apply(entity, [{ type: 'insert', keys: {}, changes: { id: 1, note: 'first' } }], false)
        expect((await db.catalog()).entities).toContainEqual(entity)
        expect((await db.structure(entity)).columns[0]).toMatchObject({ name: 'id', pk: true })
        await db.apply(entity, [{ type: 'update', keys: { id: 1 }, changes: { note: 'changed' } }], false)
        expect(
          (
            await db.page(entity, {
              page: 1,
              size: 25,
              count: true,
              field: 'note',
              op: '=',
              value: 'changed',
            })
          ).rows,
        ).toEqual([{ id: 1, note: 'changed' }])
        const streamed = []
        for await (const row of db.stream('SELECT * FROM ' + qualified)) streamed.push(row)
        expect(streamed).toEqual([{ id: 1, note: 'changed' }])
        await db.streamResult(
          {
            sql: 'SELECT id AS v, id AS v FROM ' + qualified + ' WHERE id = ' + (index ? '?' : '$1'),
            params: [1],
          },
          async (columns, rows) => {
            expect(columns).toEqual(['v', 'v (2)'])
            const values = []
            for await (const row of rows) values.push(row)
            expect(values).toEqual([{ v: 1, 'v (2)': 1 }])
          },
        )
        const active = new Session(config, resolve('dist-electron/worker.cjs'))
        try {
          await active.open()
          const plan = await active.call('explain', {
            query: {
              sql: 'UPDATE ' + qualified + " SET note = 'planned' WHERE id = " + (index ? '?' : '$1'),
              params: [1],
            },
          })
          expect(plan).toContain(index ? 'query_block' : 'Node Type')
          expect((await db.exec('SELECT note FROM ' + qualified)).rows).toEqual([{ note: 'changed' }])
          expect(
            await active.call('query', { tabId: 'first', queries: [{ sql: 'BEGIN', params: [] }] }),
          ).toMatchObject({ transaction: 'open' })
          await expect(
            active.call('query', { tabId: 'second', queries: [{ sql: 'SELECT 1', params: [] }] }),
          ).rejects.toThrow(/open transaction/)
          await expect(active.call('catalog', {})).rejects.toThrow(/open transaction/)
          expect(
            await active.call('query', { tabId: 'first', queries: [{ sql: 'ROLLBACK', params: [] }] }),
          ).toMatchObject({ transaction: 'idle' })
          const query = active
            .call('query', {
              queries: [{ sql: index ? 'SELECT SLEEP(10)' : 'SELECT pg_sleep(10)', params: [] }],
            })
            .then(
              () => undefined,
              (error) => error,
            )
          await setTimeout(400)
          expect(await active.cancel()).toBe(true)
          await query
        } finally {
          active.close()
        }
      } finally {
        await db.exec('DROP TABLE IF EXISTS ' + qualified)
        await db.close()
      }
    },
    15000,
  )
}
it.skipIf(!urls[0])(
  'authenticates an SSH tunnel and forwards a database query',
  async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { format: 'pem', type: 'pkcs1' },
      publicKeyEncoding: { format: 'pem', type: 'pkcs1' },
    })
    const parsed = utils.parseKey(privateKey)
    if (parsed instanceof Error || Array.isArray(parsed)) throw new Error('Unable to parse SSH test key')
    const fingerprint = createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '')
    const connections = new Set<Connection>()
    const server = new Server({ hostKeys: [privateKey] }, (client) => {
      connections.add(client)
      client.on('close', () => connections.delete(client))
      client.on('error', () => {})
      client.on('authentication', (ctx) => {
        if (ctx.method === 'password' && ctx.username === 'fixture' && ctx.password === 'test-only')
          ctx.accept()
        else ctx.reject()
      })
      client.on('tcpip', (accept, reject, details) => {
        if (details.destIP !== config.host || details.destPort !== config.port) {
          reject()
          return
        }
        const channel = accept(),
          socket = connect(details.destPort, details.destIP)
        socket.on('error', () => channel.destroy())
        channel.on('error', () => socket.destroy())
        channel.on('close', () => socket.destroy())
        socket.pipe(channel).pipe(socket)
      })
    })
    const config: Config = parseUrl(urls[0]!)
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    config.ssh = {
      ...defaults().ssh,
      enabled: true,
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      username: 'fixture',
      method: 'password',
      password: 'test-only',
      fingerprint,
    }
    try {
      await expect(tunnel({ ...config, ssh: { ...config.ssh, fingerprint: 'wrong' } })).rejects.toThrow()
      const forwarded = await tunnel(config)
      const db = new Database(config, forwarded.port)
      try {
        await db.open()
        expect((await db.exec('SELECT 42 AS answer')).rows).toEqual([{ answer: 42 }])
      } finally {
        await db.close()
        forwarded.close()
      }
    } finally {
      for (const c of connections) c.end()
      await new Promise<void>((resolve) => server.close(resolve))
    }
  },
  10000,
)
