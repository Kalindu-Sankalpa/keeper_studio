import { describe, expect, it } from 'vitest'
import { bindSql, mutation, quote, statements } from '../../shared/sql'
import { addRelation, createIndex, createTable, newColumn } from '../../shared/schema'
import { parseUrl } from '../../shared/types'
describe('connection URL parsing', () => {
  it('decodes credentials, IPv6 and TLS settings', () => {
    expect(parseUrl('postgresql://app:pa%23ss@[::1]:5555/test%20db?sslmode=require')).toMatchObject({
      engine: 'postgres',
      username: 'app',
      password: 'pa#ss',
      host: '::1',
      port: 5555,
      database: 'test db',
      ssl: { enabled: true, rejectUnauthorized: true },
    })
  })
  it('accepts local SQLite files and rejects unsupported engines', () => {
    expect(parseUrl('sqlite:///tmp/example%20file.sqlite').database).toBe('/tmp/example file.sqlite')
    expect(() => parseUrl('https://example.com')).toThrow()
  })
})
describe('dialect SQL', () => {
  it('quotes identifiers and parameterizes mutations', () => {
    expect(quote('mysql', 'odd`name')).toBe('`odd``name`')
    expect(
      mutation(
        'postgres',
        { schema: 'a', name: 'orders', kind: 'table' },
        { type: 'update', keys: { id: 42 }, changes: { note: "O'Reilly" } },
      ),
    ).toEqual({ sql: 'UPDATE "a"."orders" SET "note" = $1 WHERE "id" = $2', params: ["O'Reilly", 42] })
    expect(() =>
      mutation(
        'sqlite',
        { schema: 'main', name: 'items', kind: 'table' },
        { type: 'delete', keys: {}, changes: {} },
      ),
    ).toThrow(/primary key/)
  })
  it('keeps PostgreSQL dollar strings and nested comments intact', () => {
    expect(
      statements('SELECT $tag$;:skip$tag$; /* outer /* inner ; */ */ SELECT :value::text;', 'postgres').map(
        (p) => p.sql,
      ),
    ).toEqual(['SELECT $tag$;:skip$tag$', '/* outer /* inner ; */ */ SELECT :value::text'])
    expect(bindSql("SELECT $2, ':skip', :value::text, $2", 'postgres', { '2': 7, value: 'hello' })).toEqual({
      sql: "SELECT $1, ':skip', $2::text, $3",
      params: [7, 'hello', 7],
    })
  })
})

it('keeps SQLite trigger statements together', () => {
  const sql =
    'CREATE TEMP TRIGGER audit AFTER INSERT ON items BEGIN INSERT INTO log VALUES (NEW.id); UPDATE log SET n = CASE WHEN n = 0 THEN 1 ELSE n END; END; SELECT 1;'
  expect(statements(sql, 'sqlite').map((p) => p.sql)).toEqual([
    sql.slice(0, sql.lastIndexOf('; SELECT')),
    'SELECT 1',
  ])
})

it('generates table, index, and relationship DDL with quoted identifiers', () => {
  const table = { schema: 'main', name: 'year "2027"', kind: 'table' }
  expect(
    createTable('sqlite', table, [
      { ...newColumn(), name: 'id', type: 'INTEGER', primary: true, identity: true },
    ]),
  ).toBe('CREATE TABLE "main"."year ""2027""" (\n  "id" INTEGER PRIMARY KEY AUTOINCREMENT\n)')
  expect(createIndex('sqlite', table, 'month', ['id'], false)).toBe(
    'CREATE INDEX "main"."month" ON "year ""2027""" ("id")',
  )
  expect(addRelation('postgres', table, 'fk', ['id'], { ...table, name: 'parent' }, ['parent_id'])).toContain(
    'FOREIGN KEY ("id") REFERENCES "main"."parent" ("parent_id")',
  )
})

it('splits MySQL scripts with client delimiters and keeps executable comments', () => {
  const sql =
    "DELIMITER $$\nCREATE PROCEDURE demo() BEGIN SELECT '$$'; SELECT 2; END$$\nDELIMITER ;\n/*!40101 SET @value=1 */;\nSELECT 3;"
  expect(statements(sql, 'mysql').map((statement) => statement.sql)).toEqual([
    "CREATE PROCEDURE demo() BEGIN SELECT '$$'; SELECT 2; END",
    '/*!40101 SET @value=1 */',
    'SELECT 3',
  ])
})
