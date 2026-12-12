import type { Engine, Entity, ForeignKeyLink, Row } from './types'
import { quote, scan } from './sql'
export interface ModelObject {
  entity: Entity
  columns: Row[]
  indexes: Row[]
  constraints: Row[]
  triggers: Row[]
  definitions: string[]
}
export interface Position {
  x: number
  y: number
}
export interface SchemaModel {
  version: 1
  engine: Engine
  name: string
  objects: ModelObject[]
  relationships: ForeignKeyLink[]
  positions: Record<string, Position>
  warnings: string[]
}
export const modelKey = (entity: Entity) => JSON.stringify([entity.schema, entity.name, entity.kind])
export const tableKey = (entity: Entity) => JSON.stringify([entity.schema, entity.name])
export function modelSql(model: SchemaModel) {
  if (model.engine === 'sqlite' && new Set(model.objects.map((item) => item.entity.schema)).size > 1) {
    throw Error('Export one SQLite schema at a time so attached databases remain separate')
  }
  const missing = model.objects.filter((object) => !object.definitions.length)
  if (missing.length) {
    throw Error(
      'DDL is unavailable for ' +
        missing.length +
        ' selected ' +
        (missing.length === 1 ? 'object' : 'objects'),
    )
  }
  const sql: string[] = []
  if (model.engine === 'mysql') {
    sql.push('SET @KEEPER_PREVIOUS_FOREIGN_KEYS = @@FOREIGN_KEY_CHECKS;', 'SET FOREIGN_KEY_CHECKS = 0;')
  }
  const selected = [...model.objects].sort(
    (a, b) => Number(a.entity.kind === 'view') - Number(b.entity.kind === 'view'),
  )
  let current = ''
  for (const object of selected) {
    if (model.engine === 'mysql' && object.entity.schema && current !== object.entity.schema) {
      current = object.entity.schema
      sql.push('CREATE DATABASE IF NOT EXISTS ' + quote('mysql', current) + ';')
      sql.push('USE ' + quote('mysql', current) + ';')
    }
    for (const definition of object.definitions) {
      const trimmed = definition.trim().replace(/;\s*$/, '')
      if (model.engine === 'mysql' && scan(trimmed, 'mysql').semis.length) {
        let delimiter = '$$'
        while (trimmed.includes(delimiter)) delimiter += '$'
        sql.push('DELIMITER ' + delimiter + '\n' + trimmed + delimiter + '\nDELIMITER ;')
      } else sql.push(trimmed + ';')
    }
  }
  if (model.engine === 'mysql') sql.push('SET FOREIGN_KEY_CHECKS = @KEEPER_PREVIOUS_FOREIGN_KEYS;')
  return sql.join('\n\n') + '\n'
}

type Dict = Record<string, unknown>
const isObject = (value: unknown): value is Dict =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && !value.includes('\0')
const list = (value: unknown): value is Dict[] => Array.isArray(value) && value.every(isObject)
const entityValid = (item: unknown) =>
  isObject(item) &&
  text(item.schema) &&
  text(item.name) &&
  !!item.name &&
  ['table', 'view', 'routine'].includes(String(item.kind))
export function validateModel(source: unknown): SchemaModel {
  if (
    !isObject(source) ||
    source.version !== 1 ||
    !['mysql', 'postgres', 'sqlite'].includes(String(source.engine)) ||
    !text(source.name) ||
    !list(source.objects) ||
    !list(source.relationships) ||
    !Array.isArray(source.warnings) ||
    !source.warnings.every(text) ||
    !isObject(source.positions)
  ) {
    throw Error('The file is not a valid Keeper Studio schema model')
  }
  for (const item of source.objects) {
    if (
      !entityValid(item.entity) ||
      !list(item.columns) ||
      !list(item.indexes) ||
      !list(item.constraints) ||
      !list(item.triggers) ||
      !Array.isArray(item.definitions) ||
      !item.definitions.every(text)
    ) {
      throw Error('The model contains an invalid schema object')
    }
  }
  for (const link of source.relationships) {
    if (
      !entityValid(link.from) ||
      !entityValid(link.to) ||
      !text(link.name) ||
      !text(link.fromColumn) ||
      !text(link.toColumn)
    ) {
      throw Error('The model contains an invalid relationship')
    }
  }
  for (const position of Object.values(source.positions)) {
    if (
      !isObject(position) ||
      ![position.x, position.y].every(
        (coordinate) =>
          typeof coordinate === 'number' &&
          Number.isFinite(coordinate) &&
          coordinate >= 0 &&
          coordinate <= 50000,
      )
    ) {
      throw Error('The model contains an invalid diagram position')
    }
  }
  return source as unknown as SchemaModel
}
