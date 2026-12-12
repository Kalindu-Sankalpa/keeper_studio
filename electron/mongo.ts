import { BSON, MongoClient, type AbstractCursor, type Document } from 'mongodb'
import { isIP } from 'node:net'
import type { MongoRequest, NativeResult } from '../shared/native'
import type { Config } from '../shared/types'
import type { DatabaseChange } from '../shared/api'
import { mongoDatabaseName } from '../shared/databases'

const maxTimeMS = 10000
const canonical = { relaxed: false }

function document(source: string, label: string, relaxed = false): Document {
  const input = JSON.parse(source || '{}')
  const value = BSON.EJSON.deserialize(input, { relaxed })
  if (!value || Object.getPrototypeOf(value) !== Object.prototype)
    throw Error(label + ' must be an Extended JSON object')
  return value as Document
}

function pipeline(source: string): Document[] {
  const stages: unknown = JSON.parse(source)
  if (
    !Array.isArray(stages) ||
    !stages.every(
      (stage) =>
        stage &&
        typeof stage === 'object' &&
        !Array.isArray(stage) &&
        Object.keys(stage).length === 1 &&
        Object.keys(stage)[0].startsWith('$'),
    )
  )
    throw Error('Enter an array of aggregation stages')
  // MongoDB also forbids output stages inside nested pipelines.
  for (const stage of stages) {
    const key = Object.keys(stage)[0]
    if (key === '$out' || key === '$merge') throw Error('This workspace runs read-only aggregation pipelines')
  }
  return BSON.EJSON.deserialize(stages, canonical) as Document[]
}

function render(value: unknown, info: Omit<NativeResult, 'text'> = {}): NativeResult {
  return { text: BSON.EJSON.stringify(value, undefined, 2, canonical), ...info }
}
async function readPage(cursor: AbstractCursor<Document>, size: number) {
  const rows: Document[] = []
  let bytes = 0
  try {
    for await (const row of cursor) {
      if (rows.length === size) return render(rows, { count: rows.length, hasNext: true })
      bytes += BSON.calculateObjectSize(row)
      if (bytes > 8 * 1024 * 1024) throw Error('Results exceed 8 MB. Use a projection or a smaller limit.')
      rows.push(row)
    }
    return render(rows, { count: rows.length, hasNext: false })
  } finally {
    await cursor.close()
  }
}

export class MongoWorkspace {
  private client: MongoClient
  constructor(private config: Config) {
    const c = config
    const host = isIP(c.host) === 6 ? '[' + c.host + ']' : c.host
    if (!/^[\w.-]+$/.test(c.host) && isIP(c.host) !== 6) throw Error('Enter a MongoDB hostname')
    const srv = c.mongo?.srv
    this.client = new MongoClient(srv ? 'mongodb+srv://' + host : 'mongodb://' + host + ':' + c.port, {
      ...(c.username ? { auth: { username: c.username, password: c.password } } : {}),
      authSource: c.mongo?.authDatabase || undefined,
      tls: c.ssl.enabled,
      ...(c.ssl.enabled
        ? {
            tlsCAFile: c.ssl.ca || undefined,
            tlsCertificateKeyFile: c.ssl.cert || undefined,
            tlsAllowInvalidCertificates: !c.ssl.rejectUnauthorized,
            tlsAllowInvalidHostnames: !c.ssl.rejectUnauthorized,
          }
        : {}),
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 30000,
      appName: 'Keeper Studio',
    })
  }
  async open() {
    await this.client.connect()
    await this.client.db(this.config.database || 'admin').command({ ping: 1 })
    return { version: 'MongoDB' }
  }
  close() {
    return this.client.close()
  }
  async databases() {
    // Restricted accounts can enter a known database even if listing is denied.
    const names = await this.client
      .db('admin')
      .admin()
      .listDatabases({ nameOnly: true, authorizedDatabases: true })
    return names.databases.map((db) => db.name).sort()
  }
  async changeDatabase(change: DatabaseChange) {
    if (this.config.readOnly) throw Error('This connection is read only')
    mongoDatabaseName(change.name)
    const db = this.client.db(change.name)
    if (change.action === 'drop') await db.dropDatabase()
    else if (change.action === 'create') {
      if (typeof change.collection !== 'string' || !change.collection.trim())
        throw Error('Enter a name for the first collection')
      await db.createCollection(change.collection)
    } else throw Error('Unknown database operation')
  }
  async collections(db: string) {
    if (!db.trim()) throw Error('Enter a MongoDB database name')
    return (
      await this.client
        .db(db)
        .listCollections(
          {},
          {
            nameOnly: true,
            authorizedCollections: true,
          },
        )
        .toArray()
    )
      .map(({ name, type }) => ({ name, type }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
  async run(request: MongoRequest): Promise<NativeResult> {
    if (!request.database?.trim() || !request.collection?.trim()) throw Error('Select a collection first')
    const collection = this.client.db(request.database).collection(request.collection)
    if (request.type === 'indexes') return render(await collection.listIndexes({ maxTimeMS }).toArray())
    if (request.type === 'insert' || request.type === 'replace' || request.type === 'delete') {
      if (this.config.readOnly) throw Error('This connection is read only')
      if (request.type === 'insert') {
        const result = await collection.insertOne(document(request.document, 'Document'))
        return render({ insertedId: result.insertedId })
      }
      const original = document(request.original, 'Original document')
      if (!Object.hasOwn(original, '_id')) throw Error('The original document needs an _id')
      // Match the original version of the entire document to detect edits made by other clients.
      const filter = { _id: { $eq: original._id }, $expr: { $eq: ['$$ROOT', { $literal: original }] } }
      if (request.type === 'delete') {
        const result = await collection.deleteOne(filter)
        if (!result.deletedCount) throw Error('The document changed or was removed. Reload the results.')
        return render({ deletedCount: result.deletedCount })
      }
      const replacement = document(request.document, 'Document')
      if (
        !Object.hasOwn(replacement, '_id') ||
        BSON.EJSON.stringify(replacement._id, canonical) !== BSON.EJSON.stringify(original._id, canonical)
      )
        throw Error('Keep the original _id when replacing a document')
      const result = await collection.replaceOne(filter, replacement)
      if (!result.matchedCount) throw Error('The document changed or was removed. Reload the results.')
      return render({ modifiedCount: result.modifiedCount })
    }
    const size = Math.min(100, Math.max(1, Math.trunc(request.size) || 25))
    if (request.type === 'aggregate') {
      const stages = pipeline(request.pipeline)
      // Limit returned rows while leaving the requested pipeline semantics intact.
      const cursor = collection.aggregate([...stages, { $limit: size + 1 }], {
        maxTimeMS,
        batchSize: 10,
        promoteValues: false,
      })
      return readPage(cursor, size)
    }
    if (request.type !== 'find' && request.type !== 'explain') throw Error('Unknown MongoDB operation')
    const page = Math.max(0, Math.min(100000, Math.trunc(request.page) || 0))
    const cursor = collection.find(document(request.filter, 'Filter'), {
      sort: document(request.sort, 'Sort', true),
      projection: document(request.projection, 'Projection'),
      skip: size * page,
      limit: size + 1,
      batchSize: 10,
      maxTimeMS,
      promoteValues: false,
    })
    if (request.type === 'explain') return render(await cursor.explain('queryPlanner'))
    return readPage(cursor, size)
  }
}
