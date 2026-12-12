import type { Database } from './database'
import type { Entity } from '../shared/types'
import { quote, tableName } from '../shared/sql'
import { getRelationships } from './relationships'
import { modelKey, tableKey, type ModelObject, type SchemaModel } from '../shared/model'

export async function modelObjects(database: Database): Promise<Entity[]> {
  if (!database.my)
    return (await database.entities())
      .filter((entity) => entity.kind === 'table' || entity.kind === 'view')
      .map((entity) => ({ schema: entity.schema, name: entity.name, kind: entity.kind }))
  const result = await database.exec(`
    SELECT TABLE_SCHEMA AS \`schema\`, TABLE_NAME AS name, IF(TABLE_TYPE='VIEW','view','table') AS kind
    FROM information_schema.tables
    WHERE TABLE_SCHEMA=DATABASE() OR TABLE_SCHEMA NOT IN ('mysql','information_schema','performance_schema','sys')
    ORDER BY TABLE_SCHEMA, TABLE_NAME
  `)
  return result.rows.map((row) => ({ schema: row.schema, name: row.name, kind: row.kind }))
}

async function definitions(database: Database, entity: Entity): Promise<string[]> {
  const name = tableName(database.engine, entity)
  if (database.my) {
    const command = entity.kind === 'view' ? 'SHOW CREATE VIEW ' : 'SHOW CREATE TABLE '
    const result = await database.exec(command + name)
    const create = result.rows[0]?.[entity.kind === 'view' ? 'Create View' : 'Create Table']
    return typeof create === 'string' ? [create] : []
  }
  if (database.sqlite) {
    const schema = quote('sqlite', entity.schema)
    const result = await database.exec(
      'SELECT sql FROM ' +
        schema +
        ".sqlite_schema WHERE tbl_name=? AND sql IS NOT NULL AND (name=? OR type IN ('index','trigger')) ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 0 WHEN 'index' THEN 1 ELSE 2 END",
      [entity.name, entity.name],
    )
    return result.rows.map((row) => String(row.sql))
  }
  if (entity.kind === 'view') {
    const result = await database.exec('SELECT pg_get_viewdef($1::regclass, true) AS sql', [name])
    const text = result.rows[0]?.sql
    if (text) return ['CREATE VIEW ' + name + ' AS\n' + text]
  }
  return []
}

export async function reverseEngineer(database: Database, requested: Entity[]): Promise<SchemaModel> {
  const available = new Map((await modelObjects(database)).map((entity) => [modelKey(entity), entity]))
  const selected = [...new Set(requested.map(modelKey))]
  if (!selected.length) throw Error('Select one or more tables or views')
  if (selected.some((key) => !available.has(key)))
    throw Error('The available schema objects changed. Refresh the selection.')
  const objects: ModelObject[] = []
  const warnings: string[] = []
  for (const key of selected) {
    const entity = available.get(key)!
    const structure = await database.structure(entity)
    let ddl: string[] = []
    try {
      ddl = await definitions(database, entity)
    } catch (error) {
      warnings.push(entity.schema + '.' + entity.name + ' DDL could not be read: ' + (error as Error).message)
    }
    if (database.my && entity.kind === 'table') {
      for (const trigger of new Set(structure.triggers.map((row) => String(row.trigger_name)))) {
        try {
          const result = await database.exec(
            'SHOW CREATE TRIGGER ' + tableName('mysql', { ...entity, name: trigger }),
          )
          const text = result.rows[0]?.['SQL Original Statement']
          if (typeof text === 'string') ddl.push(text)
        } catch (error) {
          warnings.push('Trigger ' + trigger + ' DDL could not be read: ' + (error as Error).message)
        }
      }
    }
    objects.push({
      entity,
      columns: structure.columns,
      indexes: structure.indexes,
      constraints: structure.foreignKeys,
      triggers: structure.triggers,
      definitions: ddl,
    })
  }
  const tables = new Set(objects.map((object) => tableKey(object.entity)))
  const schemas = [...new Set(objects.map((object) => object.entity.schema))]
  const foreignKeys = await getRelationships(database, schemas)
  return {
    version: 1,
    engine: database.engine,
    name: database.config.name || database.config.database,
    objects,
    relationships: foreignKeys.filter(
      (key) => tables.has(tableKey(key.from)) || tables.has(tableKey(key.to)),
    ),
    positions: {},
    warnings,
  }
}
