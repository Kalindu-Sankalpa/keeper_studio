export type NativeResult = { text: string; count?: number; hasNext?: boolean }

export type MongoRequest =
  | {
      type: 'find' | 'explain'
      database: string
      collection: string
      filter: string
      sort: string
      projection: string
      page: number
      size: number
    }
  | { type: 'aggregate'; database: string; collection: string; pipeline: string; size: number }
  | { type: 'indexes'; database: string; collection: string }
  | { type: 'insert'; database: string; collection: string; document: string }
  | { type: 'replace'; database: string; collection: string; original: string; document: string }
  | { type: 'delete'; database: string; collection: string; original: string }

export interface MongoCollection {
  name: string
  type: string
}

export interface RedisKey {
  id: string
  name: string
}

export interface RedisPage {
  cursor: string
  pending: RedisKey[]
  keys: RedisKey[]
}

export interface RedisValue extends NativeResult {
  type: string
  ttl: number
  cursor?: string
}

export const redisReadCommands = [
  'PING',
  'DBSIZE',
  'TYPE',
  'TTL',
  'PTTL',
  'EXISTS',
  'GET',
  'MGET',
  'STRLEN',
  'GETRANGE',
  'HGET',
  'HMGET',
  'HLEN',
  'HSCAN',
  'LLEN',
  'LRANGE',
  'SCARD',
  'SISMEMBER',
  'SSCAN',
  'ZCARD',
  'ZRANGE',
  'ZSCORE',
  'ZSCAN',
  'XLEN',
  'XRANGE',
  'SCAN',
] as const

export const redisWriteCommands = [
  'SET',
  'HSET',
  'HDEL',
  'LPUSH',
  'RPUSH',
  'LPOP',
  'RPOP',
  'SADD',
  'SREM',
  'ZADD',
  'ZREM',
  'XADD',
  'XDEL',
  'EXPIRE',
  'PEXPIRE',
  'PERSIST',
  'DEL',
] as const

// JSON arrays preserve whitespace and empty arguments without shell evaluation.
export function redisCommand(input: string, readOnly: boolean): string[] {
  const args: unknown = JSON.parse(input)
  if (!Array.isArray(args) || !args.length || args.some((arg) => typeof arg !== 'string'))
    throw Error('Enter a JSON array of strings, such as ["GET", "session:1"]')
  const [verb, ...values] = args as string[]
  const command = verb.toUpperCase()
  if ((redisReadCommands as readonly string[]).includes(command)) return [command, ...values]
  if ((redisWriteCommands as readonly string[]).includes(command)) {
    if (readOnly) throw Error('This connection is read only')
    return [command, ...values]
  }
  throw Error('This command is unavailable in the Redis console')
}
