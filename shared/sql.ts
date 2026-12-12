import type { Engine, Entity, Mutation, Row } from './types'
export function quote(engine: Engine, name: string) {
  if (!name || name.includes('\0')) throw Error('Invalid identifier')
  const q = engine === 'mysql' ? '`' : '"'
  return q + name.replaceAll(q, q + q) + q
}
export const tableName = (engine: Engine, e: Entity) =>
  [e.schema, e.name]
    .filter(Boolean)
    .map((x) => quote(engine, x))
    .join('.')
export const marker = (engine: Engine, n: number) => (engine === 'postgres' ? '$' + n : '?')
export function mutation(engine: Engine, e: Entity, m: Mutation) {
  const params: any[] = [],
    table = tableName(engine, e),
    fields = Object.keys(m.changes)
  const bind = (value: any) => {
    params.push(value)
    return marker(engine, params.length)
  }
  let sql = ''
  if (m.type === 'insert') {
    sql = fields.length
      ? 'INSERT INTO ' +
        table +
        ' (' +
        fields.map((k) => quote(engine, k)).join(', ') +
        ') VALUES (' +
        fields.map((k) => bind(m.changes[k])).join(', ') +
        ')'
      : 'INSERT INTO ' + table + (engine === 'mysql' ? ' () VALUES ()' : ' DEFAULT VALUES')
  } else {
    if (!Object.keys(m.keys).length || Object.values(m.keys).some((v) => v == null))
      throw Error('A complete primary key is required')
    if (m.type === 'update' && !fields.length) throw Error('Empty update')
    sql =
      m.type === 'delete'
        ? 'DELETE FROM ' + table
        : 'UPDATE ' +
          table +
          ' SET ' +
          fields.map((k) => quote(engine, k) + ' = ' + bind(m.changes[k])).join(', ')
    sql +=
      ' WHERE ' +
      Object.entries(m.keys)
        .map(([k, v]) => quote(engine, k) + ' = ' + bind(v))
        .join(' AND ')
  }
  return { sql, params }
}
// Preserve offsets for execution at the cursor and parameter replacement.
export function scan(sql: string, engine: Engine = 'postgres', splitMysqlScript = false) {
  const semis: number[] = [],
    separators: { start: number; end: number; directive?: boolean }[] = [],
    words: { start: number; value: string }[] = [],
    parameters: { start: number; end: number; name: string }[] = []
  let i = 0
  let delimiter = ';'
  while (i < sql.length) {
    const c = sql[i],
      next = sql[i + 1]
    if (splitMysqlScript && (i === 0 || sql[i - 1] === '\n')) {
      const command = /^[ \t]*delimiter[ \t]+(\S+)[ \t]*(?:\r?\n|$)/i.exec(sql.slice(i))
      if (command) {
        separators.push({ start: i, end: i + command[0].length, directive: true })
        delimiter = command[1]
        i += command[0].length
        continue
      }
    }
    if (splitMysqlScript && sql.startsWith(delimiter, i)) {
      separators.push({ start: i, end: i + delimiter.length })
      i += delimiter.length
      continue
    }
    if (
      (c === '-' && next === '-' && (engine !== 'mysql' || !sql[i + 2] || /\s/.test(sql[i + 2]))) ||
      (engine === 'mysql' && c === '#')
    ) {
      const end = sql.indexOf('\n', i)
      i = end < 0 ? sql.length : end + 1
      continue
    }
    if (c === '/' && next === '*') {
      let depth = 1
      i += 2
      while (i < sql.length && depth) {
        if (sql.startsWith('*/', i)) {
          depth--
          i += 2
        } else if (engine === 'postgres' && sql.startsWith('/*', i)) {
          depth++
          i += 2
        } else i++
      }
      continue
    }
    if (c === "'" || c === '"' || c === '`' || (engine === 'sqlite' && c === '[')) {
      const end = c === '[' ? ']' : c,
        escapes = engine === 'mysql' || (engine === 'postgres' && c === "'" && /\bE$/i.test(sql.slice(0, i)))
      i++
      while (i < sql.length) {
        if (escapes && sql[i] === '\\') {
          i += 2
          continue
        }
        if (sql[i++] === end) {
          if (sql[i] !== end) break
          i++
        }
      }
      continue
    }
    if (c === '$' && engine === 'postgres') {
      const tag = sql.slice(i).match(/^\$(?:[a-z_]\w*)?\$/i)?.[0]
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length)
        i = end < 0 ? sql.length : end + tag.length
        continue
      }
    }
    const par =
      c === ':' && sql[i - 1] !== ':'
        ? sql.slice(i).match(/^:([a-z_]\w*)/i)
        : c === '$'
          ? sql.slice(i).match(/^\$(\d+)/)
          : null
    if (par) {
      parameters.push({ start: i, end: i + par[0].length, name: par[1] })
      i += par[0].length
      continue
    }
    if (c === ';') semis.push(i)
    if (/[a-z_]/i.test(c)) {
      let word = /^[a-z_][\w$]*/i.exec(sql.slice(i))![0]
      if (splitMysqlScript) {
        const delimiterStart = word.indexOf(delimiter)
        if (delimiterStart > 0) word = word.slice(0, delimiterStart)
      }
      words.push({ start: i, value: word.toUpperCase() })
      i += word.length
      continue
    }
    i++
  }
  return { semis, parameters, words, separators }
}
export function statements(sql: string, engine: Engine) {
  const { semis, words, separators } = scan(sql, engine, engine === 'mysql')
  const parts: { sql: string; start: number; end: number }[] = []
  let start = 0,
    wordIndex = 0,
    trigger = false,
    initial = true
  const boundaries = engine === 'mysql' ? separators : semis.map((start) => ({ start, end: start + 1 }))
  for (const boundary of [...boundaries, { start: sql.length, end: sql.length }]) {
    const end = boundary.start
    const segment = []
    while (wordIndex < words.length && words[wordIndex].start < end) segment.push(words[wordIndex++].value)
    if (initial && engine === 'sqlite') {
      const prefix = segment.filter((word, index) => index !== 1 || !['TEMP', 'TEMPORARY'].includes(word))
      trigger = prefix[0] === 'CREATE' && prefix[1] === 'TRIGGER'
    }
    if (trigger && (initial || segment[0] !== 'END') && end !== sql.length) {
      initial = false
      continue
    }
    const text = sql.slice(start, end).trim()
    if (
      text &&
      ((engine === 'mysql' && /\/\*(?:!|M!)/.test(text)) ||
        !/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*$/.test(text))
    )
      parts.push({ sql: text, start, end })
    start = boundary.end
    initial = true
    trigger = false
  }
  return parts
}
export function bindSql(sql: string, engine: Engine, values: Row) {
  const params: any[] = [],
    parts: string[] = []
  let start = 0
  for (const p of scan(sql, engine).parameters) {
    if (!Object.hasOwn(values, p.name)) throw Error('Missing parameter ' + p.name)
    params.push(values[p.name])
    parts.push(sql.slice(start, p.start), marker(engine, params.length))
    start = p.end
  }
  return { sql: parts.join('') + sql.slice(start), params }
}
