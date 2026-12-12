import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Database } from '../../electron/database'
import { modelObjects, reverseEngineer } from '../../electron/models'
import { modelSql } from '../../shared/model'
import { accountGrants, changeAccount, listAccounts } from '../../electron/accounts'
import { parseUrl } from '../../shared/types'
import { quote } from '../../shared/sql'

const fixture = process.env.KEEPER_TEST_MYSQL_ADMIN
it.skipIf(!fixture)(
  'administers accounts and role grants on a disposable MySQL server',
  async () => {
    const config = parseUrl(fixture!)
    if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') config.ssl.rejectUnauthorized = false
    const admin = new Database(config)
    const suffix = randomUUID().replaceAll('-', '').slice(0, 10)
    const account = { user: 'keeper_' + suffix, host: 'localhost' }
    const role = { user: 'role_' + suffix, host: '%' }
    const password = "TestOnly++'\\different42"
    const alternate = "new+Password'\\321"
    const targeted = 'db_' + suffix
    const neighboring = 'dbX' + suffix
    const target = { scope: 'database', database: targeted } as const
    const access = (action: 'grant' | 'revoke') =>
      changeAccount(admin, { action, account, target, privileges: ['SELECT'], grantOption: false })
    await admin.open()
    try {
      for (const name of [targeted, neighboring]) {
        await admin.exec('CREATE DATABASE ' + quote('mysql', name))
        await admin.exec('CREATE TABLE ' + quote('mysql', name) + '.items (id INT)')
      }
      await changeAccount(admin, { action: 'create-user', account, password })
      expect((await listAccounts(admin)).accounts).toContainEqual(expect.objectContaining(account))
      await access('grant')
      const user = new Database({ ...config, username: account.user, password, database: targeted })
      await user.open()
      try {
        await expect(user.exec('SELECT * FROM items')).resolves.toMatchObject({ columns: ['id'] })
        await expect(user.exec('SELECT * FROM ' + quote('mysql', neighboring) + '.items')).rejects.toThrow()
        expect((await listAccounts(user)).listingRestricted).toBe(true)
        expect(await accountGrants(user)).toEqual(
          expect.arrayContaining([expect.stringContaining('GRANT SELECT')]),
        )
      } finally {
        await user.close()
      }

      await changeAccount(admin, { action: 'create-role', account: role })
      await changeAccount(admin, { action: 'grant-role', account, role, adminOption: false })
      expect(await accountGrants(admin, account)).toEqual(
        expect.arrayContaining([expect.stringContaining(role.user)]),
      )
      await changeAccount(admin, { action: 'revoke-role', account, role, adminOption: false })
      await access('revoke')
      expect((await accountGrants(admin, account)).some((grant) => grant.includes('GRANT SELECT'))).toBe(
        false,
      )

      await admin.exec("SET SESSION sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'NO_BACKSLASH_ESCAPES')")
      await changeAccount(admin, { action: 'change-password', account, password: alternate })
      const updated = new Database({
        ...config,
        username: account.user,
        password: alternate,
        database: 'information_schema',
      })
      await updated.open()
      await updated.close()
      await changeAccount(admin, { action: 'lock', account })
      expect((await listAccounts(admin)).accounts).toContainEqual(
        expect.objectContaining({ ...account, locked: true }),
      )
      await changeAccount(admin, { action: 'unlock', account })
      await changeAccount(admin, { action: 'drop-user', account })
      expect((await listAccounts(admin)).accounts.some((entry) => entry.user === account.user)).toBe(false)
    } finally {
      await admin.exec(
        'DROP USER IF EXISTS ' + quote('mysql', account.user) + '@' + quote('mysql', account.host),
      )
      await admin.exec('DROP ROLE IF EXISTS ' + quote('mysql', role.user) + '@' + quote('mysql', role.host))
      for (const name of [targeted, neighboring])
        await admin.exec('DROP DATABASE IF EXISTS ' + quote('mysql', name))
      await admin.close()
    }
  },
  15000,
)

it.skipIf(!fixture)(
  'reverse engineers MySQL objects and foreign keys across selected schemas',
  async () => {
    const config = parseUrl(fixture!)
    if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') config.ssl.rejectUnauthorized = false
    const db = new Database(config)
    const suffix = randomUUID().replaceAll('-', '').slice(0, 8)
    const origin = 'keeper_origin_' + suffix
    const destination = 'keeper_target_' + suffix
    const parent = { schema: destination, name: 'parent', kind: 'table' }
    const child = { schema: origin, name: 'child', kind: 'table' }
    await db.open()
    try {
      await db.exec('CREATE DATABASE ' + quote('mysql', origin))
      await db.exec('CREATE DATABASE ' + quote('mysql', destination))
      await db.exec('CREATE TABLE ' + quote('mysql', destination) + '.parent (id INT PRIMARY KEY)')
      await db.exec(
        'CREATE TABLE ' +
          quote('mysql', origin) +
          '.child (id INT PRIMARY KEY, parent_id INT, CONSTRAINT fk_ref FOREIGN KEY (parent_id) REFERENCES ' +
          quote('mysql', destination) +
          '.parent(id))',
      )
      expect(await modelObjects(db)).toEqual(expect.arrayContaining([parent, child]))
      const model = await reverseEngineer(db, [parent, child])
      expect(model.relationships).toEqual([
        { name: 'fk_ref', from: child, to: parent, fromColumn: 'parent_id', toColumn: 'id' },
      ])
      expect(modelSql(model)).toContain('CREATE DATABASE IF NOT EXISTS ' + quote('mysql', origin))
      expect((await db.catalog()).completionTables).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            schema: origin,
            name: 'child',
            columns: [
              expect.objectContaining({ name: 'id' }),
              expect.objectContaining({ name: 'parent_id' }),
            ],
          }),
        ]),
      )
    } finally {
      await db.exec('DROP DATABASE IF EXISTS ' + quote('mysql', origin))
      await db.exec('DROP DATABASE IF EXISTS ' + quote('mysql', destination))
      await db.close()
    }
  },
  15000,
)
