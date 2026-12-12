import type { ModelObject, SchemaModel } from './model'
import type { Entity } from './types'

type Group = 'Columns' | 'Indexes' | 'Foreign keys' | 'Triggers' | 'Definitions'
export interface SchemaDifference {
  entity: Entity
  type: 'Added' | 'Removed' | 'Changed'
  groups: { name: Group; before: unknown; after: unknown }[]
}
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, nested]) => [key, ordered(nested)]),
    )
  return value
}
function stable(value: unknown) {
  return JSON.stringify(ordered(value))
}
function sorted(values: unknown[]) {
  return values.map(ordered).sort((a, b) => stable(a).localeCompare(stable(b)))
}
function compareGroups(model: SchemaModel, item: ModelObject): Record<Group, unknown> {
  const { entity } = item
  const foreignKeys = model.relationships.filter(
    ({ from }) => from.schema === entity.schema && from.name === entity.name,
  )
  return {
    Columns: item.columns.map(ordered),
    Indexes: sorted(
      item.indexes.map((row) => {
        if (model.engine !== 'sqlite') return row
        const { seq: _order, ...index } = row
        return index
      }),
    ),
    'Foreign keys': {
      references: sorted(
        foreignKeys.map(({ name, fromColumn, to, toColumn }) => ({
          name,
          fromColumn,
          toSchema: to.schema === entity.schema ? '' : to.schema,
          toTable: to.name,
          toColumn,
        })),
      ),
      constraints: sorted(
        item.constraints.map((constraint) =>
          constraint.referenced_table_schema === entity.schema
            ? { ...constraint, referenced_table_schema: '' }
            : constraint,
        ),
      ),
    },
    Triggers: sorted(item.triggers),
    Definitions: sorted(
      item.definitions.map((sql, index) => {
        const clean = sql.trim().replace(/;$/, '').replaceAll('\r\n', '\n')
        // MySQL emits the current data-dependent next ID at the end of SHOW CREATE TABLE.
        return model.engine === 'mysql' && entity.kind === 'table' && index === 0
          ? clean.replace(/(\)\s+ENGINE=[^\r\n]*?)\s+AUTO_INCREMENT=\d+(?=\s|$)/i, '$1')
          : clean
      }),
    ),
  }
}
export function compareSchemas(before: SchemaModel, after: SchemaModel, left: string, right: string) {
  if (before.engine !== after.engine) throw Error('Choose snapshots from the same database engine')
  const objects = (model: SchemaModel, schema: string) =>
    new Map(
      model.objects
        .filter((item) => item.entity.schema === schema)
        .map((item) => [JSON.stringify([item.entity.kind, item.entity.name]), item]),
    )
  const base = objects(before, left),
    target = objects(after, right)
  const changes: SchemaDifference[] = []
  for (const key of [...new Set([...base.keys(), ...target.keys()])].sort()) {
    const old = base.get(key),
      next = target.get(key)
    if (!old || !next) {
      changes.push({ entity: (next || old)!.entity, type: next ? 'Added' : 'Removed', groups: [] })
      continue
    }
    const a = compareGroups(before, old),
      b = compareGroups(after, next)
    const groups = (Object.keys(a) as Group[])
      .filter((group) => stable(a[group]) !== stable(b[group]))
      .map((name) => ({ name, before: a[name], after: b[name] }))
    if (groups.length) changes.push({ entity: next.entity, type: 'Changed', groups })
  }
  return changes
}
