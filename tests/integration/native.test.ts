import { randomUUID } from 'node:crypto'
import { MongoClient } from 'mongodb'
import Redis from 'ioredis'
import { describe, expect, it } from 'vitest'
import { MongoWorkspace } from '../../electron/mongo'
import { RedisWorkspace } from '../../electron/redis'
import { parseUrl } from '../../shared/types'

const mongoUrl = process.env.KEEPER_TEST_MONGO
const redisUrl = process.env.KEEPER_TEST_REDIS

describe.skipIf(!mongoUrl)('MongoDB document developer tools', () => {
  it('browses, plans and aggregates BSON documents and prevents stale writes', async () => {
    const config = parseUrl(mongoUrl!)
    const database = 'keeper_test_' + randomUUID().replaceAll('-', '')
    const collection = 'inventory'
    const path = { database, collection }
    const seed = new MongoClient(mongoUrl!)
    const workspace = new MongoWorkspace(config)
    const readOnly = new MongoWorkspace({ ...config, readOnly: true })
    const find = {
      type: 'find',
      ...path,
      filter: '{}',
      sort: '{"_id":1}',
      projection: '{}',
      page: 0,
      size: 1,
    } as const
    const id = '{"$oid":"6565a8cd987d4fcfe534c860"}'
    try {
      await workspace.open()
      await workspace.run({
        ...path,
        type: 'insert',
        document: '{"_id":' + id + ',"big":{"$numberLong":"9007199254740993"}}',
      })
      await workspace.run({ ...path, type: 'insert', document: '{"name":"second"}' })
      expect(await workspace.databases()).toContain(database)
      expect(await workspace.collections(database)).toEqual([{ name: collection, type: 'collection' }])
      expect(await workspace.run(find)).toMatchObject({ count: 1, hasNext: true })
      expect(await workspace.run({ ...find, page: 1 })).toMatchObject({ count: 1, hasNext: false })
      const first = await workspace.run({ ...find, filter: '{"_id":' + id + '}' })
      const original = JSON.stringify(JSON.parse(first.text)[0])
      expect(original).toContain('9007199254740993')
      expect((await workspace.run({ ...find, type: 'explain' })).text).toContain('queryPlanner')
      expect((await workspace.run({ ...path, type: 'indexes' })).text).toContain('_id_')
      expect(
        (await workspace.run({ ...path, type: 'aggregate', pipeline: '[{"$count":"total"}]', size: 25 }))
          .text,
      ).toContain('"total"')
      await expect(
        workspace.run({ ...path, type: 'aggregate', pipeline: '[{"$out":"copy"}]', size: 25 }),
      ).rejects.toThrow('read-only')
      await workspace.run({
        ...path,
        type: 'replace',
        original,
        document: '{"_id":' + id + ',"name":"changed"}',
      })
      await expect(workspace.run({ ...path, type: 'delete', original })).rejects.toThrow('changed')
      await expect(readOnly.run({ ...path, type: 'delete', original })).rejects.toThrow('read only')
      const latest = await workspace.run({ ...find, filter: '{"_id":' + id + '}' })
      await workspace.run({ ...path, type: 'delete', original: JSON.stringify(JSON.parse(latest.text)[0]) })
      expect((await workspace.run({ ...find, filter: '{"_id":' + id + '}' })).count).toBe(0)
    } finally {
      await workspace.close()
      await readOnly.close()
      try {
        await seed.db(database).dropDatabase()
      } finally {
        await seed.close()
      }
    }
  }, 30000)
})

describe.skipIf(!redisUrl)('Redis key developer tools', () => {
  it('scans with pagination, inspects binary and typed values, and applies expiration', async () => {
    const config = parseUrl(redisUrl!)
    const seed = new Redis(redisUrl!)
    const workspace = new RedisWorkspace(config)
    const readOnly = new RedisWorkspace({ ...config, readOnly: true })
    const prefix = 'keeper:' + randomUUID() + ':'
    const key = (name: string) => prefix + name
    const binary = Buffer.concat([Buffer.from(prefix), Buffer.from([0xff])])
    const id = (name: string | Buffer) => Buffer.from(name).toString('base64')
    try {
      await workspace.open()
      await readOnly.open()
      const multi = seed.multi()
      for (let i = 0; i < 63; i++) multi.set(key('num:' + i), String(i))
      await multi
        .set(binary, Buffer.from([0xfa]))
        .hset(key('hash'), 'field', 'value')
        .rpush(key('list'), '1', '2')
        .zadd(key('zset'), 1, 'member')
        .sadd(key('set'), 'member')
        .xadd(key('stream'), '*', 'field', 'value')
        .exec()
      let cursor = '0',
        pending = [] as Awaited<ReturnType<typeof workspace.keys>>['pending']
      const names = new Set()
      do {
        const result = await workspace.keys(key('*'), cursor, pending)
        expect(result.keys.length).toBeLessThanOrEqual(50)
        for (const entry of result.keys) names.add(entry.id)
        cursor = result.cursor
        pending = result.pending
      } while (cursor || pending.length)
      expect(names.size).toBe(69)
      expect(JSON.parse((await workspace.value(id(binary), 0, '0')).text)).toEqual({ base64: '+g==' })
      expect(JSON.parse((await workspace.value(id(key('hash')), 0, '0')).text)).toEqual([
        { field: 'field', value: 'value' },
      ])
      expect((await workspace.value(id(key('list')), 0, '0')).type).toBe('list')
      expect((await workspace.value(id(key('zset')), 0, '0')).text).toContain('member')
      expect((await workspace.value(id(key('set')), 0, '0')).text).toContain('member')
      expect((await workspace.value(id(key('stream')), 0, '0')).text).toContain('value')
      expect(await workspace.ttl(id(binary), 180)).toBe(true)
      expect((await workspace.value(id(binary), 0, '0')).ttl).toBeGreaterThan(0)
      expect(await workspace.ttl(id(binary), null)).toBe(true)
      expect((await workspace.value(id(binary), 0, '0')).ttl).toBe(-1)
      expect((await readOnly.command(JSON.stringify(['GET', key('num:1')]))).text).toBe('"1"')
      await expect(readOnly.command(JSON.stringify(['SET', key('num:1'), '2']))).rejects.toThrow('read only')
      await expect(readOnly.ttl(id(binary), 180)).rejects.toThrow('read only')
      expect((await workspace.command(JSON.stringify(['SET', key('num:1'), 'two words']))).text).toBe('"OK"')
    } finally {
      workspace.close()
      readOnly.close()
      await seed.del(
        binary,
        ...Array.from({ length: 63 }, (_, i) => key('num:' + i)),
        ...['hash', 'list', 'zset', 'set', 'stream'].map(key),
      )
      seed.disconnect()
    }
  }, 20000)
})
