declare module 'pg-query-stream' {
  import { Submittable } from 'pg'
  import { Readable } from 'stream'
  export default class QueryStream extends Readable implements Submittable {
    constructor(sql: string, params?: unknown[], options?: { rowMode: 'array' })
    _result: { fields: { name: string }[] }
    submit(connection: any): void
  }
}
