import { modelKey, tableKey, type ModelObject, type SchemaModel } from './model'
import { statements } from './sql'
import type { Entity, ForeignKeyLink, Row } from './types'

interface Token {
  text: string
  start: number
  end: number
}
const tokenPattern =
  /`(?:[^`]|``)*`|'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"|\/\*[\s\S]*?\*\/|(?:--(?=\s)|#)[^\n]*|[\p{L}\p{N}_$]+|[^\s]/gu
const keyword = (token?: Token) => token?.text.toUpperCase()
function identifier(token?: Token) {
  if (!token) return undefined
  const value = token.text
  if (value[0] === '`' || value[0] === '"')
    return value.slice(1, -1).replaceAll(value[0] + value[0], value[0])
  return /^[\p{L}\p{N}_$]+$/u.test(value) ? value : undefined
}
function entityAt(tokens: Token[], at: number, schema: string, kind = 'table') {
  const first = identifier(tokens[at])
  if (!first) return undefined
  const dotted = tokens[at + 1]?.text === '.'
  const second = dotted ? identifier(tokens[at + 2]) : undefined
  if (dotted && !second) return undefined
  return {
    entity: { schema: second ? first : schema, name: second || first, kind },
    next: at + (second ? 3 : 1),
  }
}
function splitBody(tokens: Token[], open: number) {
  if (tokens[open]?.text !== '(') return []
  let depth = 0
  let clause: Token[] = []
  const clauses: Token[][] = []
  for (const token of tokens.slice(open + 1)) {
    if (token.text === ')' && depth === 0) {
      if (clause.length) clauses.push(clause)
      break
    }
    if (token.text === ',' && depth === 0) {
      clauses.push(clause)
      clause = []
      continue
    }
    if (token.text === '(') depth++
    if (token.text === ')') depth--
    clause.push(token)
  }
  return clauses
}
function keyColumns(tokens: Token[], open: number) {
  return splitBody(tokens, open).flatMap((part) => {
    const column = identifier(part[0])
    return column ? [column] : []
  })
}

function tableDefinition(sql: string, tokens: Token[], entity: Entity, start: number) {
  const columns: Row[] = [],
    indexes: Row[] = [],
    constraints: Row[] = [],
    links: ForeignKeyLink[] = []
  const primary: string[] = []
  for (const part of splitBody(tokens, start)) {
    const first = keyword(part[0])
    if (first === 'PRIMARY') {
      primary.push(...keyColumns(part, 2))
      indexes.push({ name: 'PRIMARY', columns: primary.join(', '), unique: true })
      continue
    }
    const foreign = part.findIndex((token) => keyword(token) === 'FOREIGN')
    if (foreign >= 0 && (first === 'CONSTRAINT' || first === 'FOREIGN')) {
      const references = part.findIndex((token) => keyword(token) === 'REFERENCES')
      const from = keyColumns(
        part,
        part.findIndex((token) => token.text === '('),
      )
      const to = references >= 0 ? entityAt(part, references + 1, entity.schema) : undefined
      if (!to) continue
      const columns = keyColumns(part, to.next)
      const name = first === 'CONSTRAINT' ? identifier(part[1]) || 'Foreign key' : 'Foreign key'
      constraints.push({
        name,
        columns: from.join(', '),
        references: to.entity.schema + '.' + to.entity.name,
      })
      from.forEach((column, i) => {
        if (columns[i])
          links.push({ name, from: entity, fromColumn: column, to: to.entity, toColumn: columns[i] })
      })
      continue
    }
    if (first && ['INDEX', 'KEY', 'UNIQUE', 'FULLTEXT', 'SPATIAL'].includes(first)) {
      const open = part.findIndex((token) => token.text === '(')
      const names = keyColumns(part, open)
      indexes.push({
        name: open > 0 ? identifier(part[open - 1]) : '',
        columns: names.join(', '),
        unique: first === 'UNIQUE',
      })
      continue
    }
    if (first === 'CHECK' || first === 'CONSTRAINT') {
      constraints.push({ definition: sql.slice(part[0].start, part.at(-1)!.end) })
      continue
    }
    const name = identifier(part[0])
    if (!name || !part[1]) continue
    const attrs = new Set([
      'NOT',
      'NULL',
      'DEFAULT',
      'AUTO_INCREMENT',
      'PRIMARY',
      'UNIQUE',
      'COMMENT',
      'CHECK',
      'REFERENCES',
      'GENERATED',
      'COLLATE',
    ])
    const attr = part.findIndex((token, index) => index > 1 && attrs.has(keyword(token) || ''))
    const typeEnd = attr < 0 ? part.at(-1)!.end : part[attr].start
    const defaultIndex = part.findIndex((token) => keyword(token) === 'DEFAULT')
    const defaultValue = defaultIndex >= 0 ? part[defaultIndex + 1]?.text : undefined
    columns.push({
      name,
      type: sql.slice(part[1].start, typeEnd).trim(),
      nullable: !part.some((token, i) => keyword(token) === 'NOT' && keyword(part[i + 1]) === 'NULL'),
      pk: part.some((token, i) => keyword(token) === 'PRIMARY' && keyword(part[i + 1]) === 'KEY'),
      default_value: defaultValue ?? null,
    })
  }
  for (const column of columns) if (primary.includes(column.name)) column.pk = true
  return { columns, indexes, constraints, links }
}

// Read MySQL CREATE statements as data. The script is never sent to a database.
export function importMySqlModel(script: string, name: string): SchemaModel {
  const model: SchemaModel = {
    version: 1,
    engine: 'mysql',
    name,
    objects: [],
    relationships: [],
    positions: {},
    warnings: [],
  }
  const objects = new Map<string, ModelObject>()
  const deferred: { entity: Entity; sql: string }[] = []
  let schema = ''
  let skipped = 0
  for (const part of statements(script, 'mysql')) {
    const sql = part.sql
    const tokens = Array.from(sql.matchAll(tokenPattern), (match) => ({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length,
    })).filter((token) => !/^(?:--(?=\s)|#|\/\*)/.test(token.text))
    if (keyword(tokens[0]) === 'USE') {
      schema = identifier(tokens[1]) || schema
      continue
    }
    if (keyword(tokens[0]) !== 'CREATE') {
      skipped++
      continue
    }
    const type = tokens.findIndex(
      (token, index) =>
        index > 0 &&
        ['TABLE', 'VIEW', 'INDEX', 'TRIGGER', 'DATABASE', 'SCHEMA'].includes(keyword(token) || ''),
    )
    if (type < 0) {
      skipped++
      continue
    }
    const kind = keyword(tokens[type])
    if (kind === 'DATABASE' || kind === 'SCHEMA') continue
    if (kind === 'INDEX' || kind === 'TRIGGER') {
      const on = tokens.findIndex((token) => keyword(token) === 'ON')
      const target = on >= 0 ? entityAt(tokens, on + 1, schema) : undefined
      if (target) deferred.push({ entity: target.entity, sql })
      else skipped++
      continue
    }
    const start = keyword(tokens[type + 1]) === 'IF' ? type + 4 : type + 1
    const target = entityAt(tokens, start, schema, kind === 'VIEW' ? 'view' : 'table')
    if (!target) {
      skipped++
      continue
    }
    if (kind === 'TABLE' && tokens[target.next]?.text !== '(') {
      skipped++
      continue
    }
    const { entity } = target
    const { columns, indexes, constraints, links } =
      kind === 'TABLE'
        ? tableDefinition(sql, tokens, entity, target.next)
        : { columns: [], indexes: [], constraints: [], links: [] }
    objects.set(modelKey(entity), { entity, columns, indexes, constraints, triggers: [], definitions: [sql] })
    model.relationships = model.relationships
      .filter((link) => tableKey(link.from) !== tableKey(entity))
      .concat(links)
  }
  for (const item of deferred) {
    const object = objects.get(modelKey(item.entity))
    if (object) object.definitions.push(item.sql)
    else skipped++
  }
  model.objects = [...objects.values()]
  if (skipped)
    model.warnings.push(
      skipped +
        ' statements were skipped. Import reads CREATE definitions and ignores data and unsupported statements.',
    )
  if (!model.objects.length)
    throw Error('The script did not contain supported MySQL CREATE TABLE or CREATE VIEW statements')
  return model
}
