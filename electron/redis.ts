import Redis from 'ioredis'
import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import {
  redisCommand,
  type NativeResult,
  type RedisKey,
  type RedisPage,
  type RedisValue,
} from '../shared/native'
import type { Config } from '../shared/types'

function show(value: unknown): unknown {
  if (Buffer.isBuffer(value)) {
    const text = value.toString('utf8')
    return Buffer.from(text).equals(value) ? text : { base64: value.toString('base64') }
  }
  return Array.isArray(value) ? value.map(show) : value
}

function keyEntry(value: Buffer): RedisKey {
  const name = show(value)
  return {
    id: value.toString('base64'),
    name: typeof name === 'string' ? name : '[base64] ' + value.toString('base64'),
  }
}

function render(value: unknown) {
  return JSON.stringify(show(value), null, 2)
}

const pageSize = 50
export class RedisWorkspace {
  private client: Redis
  constructor(
    private config: Config,
    forwardPort?: number,
  ) {
    const c = config
    const certs = c.ssl.enabled
      ? Object.fromEntries(
          (['ca', 'cert', 'key'] as const)
            .filter((key) => c.ssl[key])
            .map((key) => [key, readFileSync(c.ssl[key])]),
        )
      : {}
    this.client = new Redis({
      host: forwardPort ? '127.0.0.1' : c.host,
      port: forwardPort || c.port,
      username: c.username || undefined,
      password: c.password || undefined,
      db: Number(c.database || '0'),
      tls: c.ssl.enabled
        ? {
            ...certs,
            servername: isIP(c.host) ? undefined : c.host,
            rejectUnauthorized: c.ssl.rejectUnauthorized,
          }
        : undefined,
      lazyConnect: true,
      enableReadyCheck: false,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      connectTimeout: 10000,
      commandTimeout: 10000,
    })
    this.client.on('error', () => {})
  }
  async open() {
    await this.client.connect()
    await this.client.ping()
    return { version: 'Redis' }
  }
  close() {
    this.client.disconnect()
  }
  async databases() {
    try {
      const [, count] = (await this.client.config('GET', 'databases')) as string[]
      const size = Number(count)
      if (Number.isSafeInteger(size) && size > 0 && size <= 1024)
        return Array.from({ length: size }, (_, index) => String(index))
    } catch {
      // Managed servers and limited ACLs may block CONFIG.
    }
    const stats = await this.client.info('keyspace').catch(() => '')
    return [...new Set(['0', this.config.database || '0', ...Array.from(stats.matchAll(/^db(\d+):/gm), (entry) => entry[1])])]
      .sort((a, b) => Number(a) - Number(b))
  }
  async keys(pattern: string, cursor: string, pending: RedisKey[]): Promise<RedisPage> {
    const keys = pending.slice(0, pageSize)
    let remaining = pending.slice(pageSize)
    const seen = new Set(keys.map((key) => key.id))
    // Each SCAN can return zero or more than COUNT. Bound the work and keep overflow.
    for (let attempt = 0; keys.length < pageSize && cursor && attempt < 12; attempt++) {
      const [next, batch] = await this.client.scanBuffer(cursor, 'MATCH', pattern || '*', 'COUNT', '100')
      cursor = next.toString() === '0' ? '' : next.toString()
      for (const item of batch) {
        const key = keyEntry(item)
        if (seen.has(key.id)) continue
        seen.add(key.id)
        if (keys.length < pageSize) keys.push(key)
        else remaining.push(key)
      }
    }
    return { cursor, keys, pending: remaining }
  }
  async value(id: string, offset: number, cursor: string): Promise<RedisValue> {
    const key = Buffer.from(id, 'base64')
    const [type, ttl] = await Promise.all([this.client.type(key), this.client.pttl(key)])
    let value: unknown = null,
      next: string | undefined,
      hasNext = false
    const start = Math.max(0, Math.trunc(offset) || 0)
    if (type === 'string') {
      const count = await this.client.strlen(key)
      value = await this.client.getrangeBuffer(key, start, start + 8191)
      hasNext = start + 8192 < count
    } else if (type === 'list' || type === 'zset') {
      const result =
        type === 'list'
          ? await this.client.lrangeBuffer(key, start, start + pageSize)
          : await this.client.zrangeBuffer(key, start, start + pageSize, 'WITHSCORES')
      hasNext = result.length > pageSize * (type === 'list' ? 1 : 2)
      value =
        type === 'list'
          ? result.slice(0, pageSize)
          : Array.from({ length: Math.floor(Math.min(result.length, pageSize * 2) / 2) }, (_, i) => ({
              member: show(result[i * 2]),
              score: result[i * 2 + 1].toString(),
            }))
    } else if (type === 'set' || type === 'hash') {
      const [position, results] =
        type === 'set'
          ? await this.client.sscanBuffer(key, cursor, 'COUNT', String(pageSize))
          : await this.client.hscanBuffer(key, cursor, 'COUNT', String(pageSize))
      next = position.toString()
      hasNext = next !== '0'
      value =
        type === 'set'
          ? results
          : Array.from({ length: Math.floor(results.length / 2) }, (_, index) => ({
              field: show(results[index * 2]),
              value: show(results[index * 2 + 1]),
            }))
    } else if (type === 'stream') {
      const rows = await this.client.xrangeBuffer(
        key,
        cursor === '0' ? '-' : cursor,
        '+',
        'COUNT',
        pageSize + 2,
      )
      const entries = rows.filter(([entry]) => entry.toString() !== cursor)
      value = entries.slice(0, pageSize)
      hasNext = entries.length > pageSize
      next = entries[pageSize - 1]?.[0].toString()
    }
    return { type, ttl, cursor: next, hasNext, text: render(value) }
  }
  async ttl(id: string, seconds: number | null) {
    if (this.config.readOnly) throw Error('This connection is read only')
    if (seconds !== null && (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 2147483647))
      throw Error('Enter an expiration between 1 and 2147483647 seconds')
    const key = Buffer.from(id, 'base64')
    return Boolean(await (seconds === null ? this.client.persist(key) : this.client.expire(key, seconds)))
  }
  async command(input: string): Promise<NativeResult> {
    const [command, ...args] = redisCommand(input, this.config.readOnly)
    return { text: render(await this.client.callBuffer(command, ...args)) }
  }
}
