import { quote } from '../shared/sql'
import type { Database } from './database'
import type { Entity, ForeignKeyLink, Row } from '../shared/types'

const entity = (schema: string, name: string): Entity => ({ kind: 'table', schema, name })
export async function getRelationships(database: Database, schemas?: string[]): Promise<ForeignKeyLink[]> {
  let rows: Row[]
  if (database.sqlite) {
    rows = []
    for (const schema of await database.sqliteSchemas()) {
      const result = await database.exec(
        `
        SELECT ? AS source_schema, table_list.name AS source_table, fk."from" AS source_column,
          ? AS target_schema, fk."table" AS target_table, COALESCE(fk."to", target_column.name) AS target_column,
          'FK ' || fk.id AS name
        FROM ${quote('sqlite', schema)}.sqlite_schema AS table_list
        JOIN pragma_foreign_key_list(table_list.name, ?) AS fk
        LEFT JOIN pragma_table_info(fk."table", ?) AS target_column
          ON fk."to" IS NULL AND target_column.pk = fk.seq + 1
        WHERE table_list.type='table' AND table_list.name NOT GLOB 'sqlite_*'
        ORDER BY table_list.name, fk.id, fk.seq
      `,
        [schema, schema, schema, schema],
      )
      rows.push(...result.rows)
    }
  } else if (database.pg) {
    rows = (
      await database.exec(`
      SELECT source_ns.nspname AS source_schema, source.relname AS source_table, src_column.attname AS source_column,
        target_ns.nspname AS target_schema, target.relname AS target_table, dest_column.attname AS target_column,
        fk.conname AS name
      FROM pg_constraint AS fk
      JOIN pg_class AS source ON source.oid=fk.conrelid
      JOIN pg_namespace AS source_ns ON source_ns.oid=source.relnamespace
      JOIN pg_class AS target ON target.oid=fk.confrelid
      JOIN pg_namespace AS target_ns ON target_ns.oid=target.relnamespace
      JOIN unnest(fk.conkey,fk.confkey) WITH ORDINALITY AS keys(src,dest, position) ON true
      JOIN pg_attribute AS src_column ON src_column.attrelid=source.oid AND src_column.attnum=keys.src
      JOIN pg_attribute AS dest_column ON dest_column.attrelid=target.oid AND dest_column.attnum=keys.dest
      WHERE fk.contype='f' AND source_ns.nspname NOT IN ('pg_catalog','information_schema')
        AND has_table_privilege(source.oid,'SELECT')
      ORDER BY source_schema,source_table,name,keys.position
    `)
    ).rows
  } else {
    const names = schemas?.length ? 'IN (' + schemas.map(() => '?').join(', ') + ')' : '=DATABASE()'
    rows = (
      await database.exec(
        `
      SELECT table_schema AS source_schema,table_name AS source_table,column_name AS source_column,
        referenced_table_schema AS target_schema,referenced_table_name AS target_table,
        referenced_column_name AS target_column,constraint_name AS name
      FROM information_schema.key_column_usage
      WHERE table_schema ${names} AND referenced_table_name IS NOT NULL
      ORDER BY source_table,constraint_name,ordinal_position
    `,
        schemas?.length ? schemas : [],
      )
    ).rows
  }
  return rows.map((row) => ({
    name: row.name,
    from: entity(row.source_schema, row.source_table),
    to: entity(row.target_schema, row.target_table),
    fromColumn: row.source_column,
    toColumn: row.target_column,
  }))
}
