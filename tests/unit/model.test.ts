import { expect, it } from 'vitest'
import { Database } from '../../electron/database'
import { reverseEngineer } from '../../electron/models'
import { importMySqlModel } from '../../shared/mysqlModelImport'
import { modelSql, validateModel } from '../../shared/model'
import { defaults } from '../../shared/types'

it('reverse engineers SQLite metadata and exports its schema definitions', async () => {
  const db = new Database({ ...defaults(), database: ':memory:' })
  await db.open()
  try {
    db.sqlite!.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));
      CREATE INDEX child_parent ON child(parent_id);
    `)
    const model = await reverseEngineer(
      db,
      ['parent', 'child'].map((name) => ({ name, schema: 'main', kind: 'table' })),
    )
    expect(model.objects).toHaveLength(2)
    expect(model.relationships).toEqual([
      expect.objectContaining({ fromColumn: 'parent_id', toColumn: 'id' }),
    ])
    expect(modelSql(model)).toContain('CREATE INDEX child_parent ON child(parent_id);')
    expect(validateModel(JSON.parse(JSON.stringify(model)))).toEqual(model)
  } finally {
    await db.close()
  }
})

it('reads MySQL CREATE scripts without applying data or unrelated statements', () => {
  const model = importMySqlModel(
    `
    USE \`sample_db\`;
    CREATE TABLE \`parent table\` (a int, b int, PRIMARY KEY(a,b));
    CREATE TABLE child (id int NOT NULL, a int, b int, note varchar(20) DEFAULT 'a,b',
      CONSTRAINT fk_child FOREIGN KEY(a,b) REFERENCES \`parent table\`(a,b),
      UNIQUE KEY uq_note (note));
    CREATE VIEW child_view AS SELECT id FROM child;
    INSERT INTO child VALUES (1,2,3,'row');
    DROP TABLE child;
    DELIMITER $$
    CREATE TRIGGER audit BEFORE INSERT ON child FOR EACH ROW BEGIN SET NEW.note = 'logged'; END$$
    DELIMITER ;
  `,
    'fixture',
  )
  expect(model.objects).toHaveLength(3)
  expect(model.relationships.map((relationship) => relationship.toColumn)).toEqual(['a', 'b'])
  expect(model.objects[1].columns).toContainEqual(
    expect.objectContaining({ name: 'note', type: 'varchar(20)', default_value: "'a,b'" }),
  )
  const ddl = modelSql(model)
  expect(ddl).toContain('UNIQUE KEY uq_note')
  expect(ddl).toContain('CREATE TRIGGER audit')
  expect(ddl).not.toContain('DROP TABLE')
  expect(model.warnings[0]).toContain('2 statements')
})

it('rejects malformed schema models', () => {
  expect(() => validateModel({ version: 1, engine: 'mysql', objects: [null] })).toThrow(/valid Keeper/)
})
