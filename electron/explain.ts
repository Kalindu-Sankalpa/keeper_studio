import { scan, statements } from '../shared/sql'
import type { Query } from '../shared/types'
import type { Database } from './database'

const commands = new Set(['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'VALUES'])
export async function explain(db: Database, query: Query) {
  const engine = db.engine
  const parts = statements(query.sql, engine)
  if (parts.length !== 1 || !commands.has(scan(parts[0].sql, engine).words[0]?.value))
    throw Error('Select one SELECT, INSERT, UPDATE, DELETE, REPLACE, VALUES or WITH statement')
  const prefix =
    engine === 'sqlite'
      ? 'EXPLAIN QUERY PLAN '
      : engine === 'postgres'
        ? 'EXPLAIN (FORMAT JSON) '
        : 'EXPLAIN FORMAT=JSON '
  const response = await db.exec(prefix + parts[0].sql, query.params)
  const value = engine === 'sqlite' ? response.rows : response.rows[0]?.[response.columns[0]]
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return value
    }
  }
  return JSON.stringify(value ?? [], null, 2)
}
