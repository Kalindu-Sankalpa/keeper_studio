import type { Database } from './database'
import { databasePrivileges, tablePrivileges } from '../shared/accounts'
import type { AccountAction, AccountDirectory, AccountName, GrantTarget } from '../shared/accounts'
import { quote, scan } from '../shared/sql'

function requireMySQL(database: Database) {
  if (!database.my) throw Error('Accounts and privileges are available for MySQL-compatible connections')
}

function accountSql(value: AccountName) {
  if (
    typeof value?.user !== 'string' ||
    typeof value.host !== 'string' ||
    !value.host ||
    /[\x00-\x1f\x7f]/.test(value.user + value.host)
  ) {
    throw Error('Enter an account name and host')
  }
  // MySQL account syntax accepts identifiers on both sides of @. Backticks avoid string escape modes.
  return (value.user ? quote('mysql', value.user) : "''") + '@' + quote('mysql', value.host)
}

function passwordSql(password: string, noBackslashEscapes: boolean) {
  if (typeof password !== 'string' || !password || password.includes('\0')) {
    throw Error('Enter a non-empty password')
  }
  const literal = noBackslashEscapes ? password : password.replaceAll('\\', '\\\\')
  return "'" + literal.replaceAll("'", "''") + "'"
}

const serverRoles = (version: string) => !/mariadb/i.test(version) && Number(version.split('.')[0]) >= 8
const accessDenied =
  /^(?:ER_(?:TABLEACCESS_DENIED_ERROR|DBACCESS_DENIED_ERROR|SPECIFIC_ACCESS_DENIED_ERROR|ACCESS_DENIED_ERROR))$/
const codeOf = (error: unknown) => (error as { code?: string }).code || ''

async function version(database: Database) {
  return String((await database.exec('SELECT VERSION() AS version')).rows[0].version)
}
async function supportedPrivileges(database: Database) {
  const { rows } = await database.exec('SHOW PRIVILEGES')
  return rows
    .filter((row) => typeof row.Privilege === 'string')
    .map((row) => String(row.Privilege).toUpperCase())
    .filter(
      (name) =>
        /^[A-Z][A-Z0-9_ ]*$/.test(name) && !['USAGE', 'GRANT OPTION', 'ALL', 'ALL PRIVILEGES'].includes(name),
    )
    .sort()
}

export async function listAccounts(database: Database): Promise<AccountDirectory> {
  requireMySQL(database)
  const server = await version(database)
  const current = String((await database.exec('SELECT CURRENT_USER() AS account')).rows[0].account)
  const split = current.lastIndexOf('@')
  const self = { user: current.slice(0, split), host: current.slice(split + 1) }
  const privileges = await supportedPrivileges(database)
  try {
    const lockedColumn = /mariadb/i.test(server) ? '' : ', account_locked AS locked'
    const { rows } = await database.exec(
      'SELECT User AS user, Host AS host, plugin' + lockedColumn + ' FROM mysql.user ORDER BY User, Host',
    )
    return {
      accounts: rows.map((row) => ({
        user: row.user,
        host: row.host,
        plugin: row.plugin,
        locked: row.locked === undefined ? undefined : row.locked === 'Y',
        current: row.user === self.user && row.host === self.host,
      })),
      privileges,
      roles: serverRoles(server),
      listingRestricted: false,
    }
  } catch (error) {
    if (!accessDenied.test(codeOf(error))) throw error
    return {
      accounts: [{ ...self, plugin: '', current: true }],
      privileges,
      roles: serverRoles(server),
      listingRestricted: true,
    }
  }
}

export async function accountGrants(database: Database, account?: AccountName) {
  requireMySQL(database)
  const { rows } = await database.exec(account ? 'SHOW GRANTS FOR ' + accountSql(account) : 'SHOW GRANTS')
  return rows.map((row) => {
    const definition = String(Object.values(row)[0])
    // MariaDB can include authentication material in SHOW GRANTS.
    const authentication = scan(definition, 'mysql').words.find((word) => word.value === 'IDENTIFIED')
    return authentication ? definition.slice(0, authentication.start).trimEnd() : definition
  })
}

async function grantScope(database: Database, target: GrantTarget) {
  if (target?.scope === 'global') return '*.*'
  if (target?.scope !== 'database' && target?.scope !== 'table') throw Error('Choose a privilege scope')
  if (typeof target.database !== 'string') throw Error('Choose a database')
  if (target.scope === 'table') {
    return quote('mysql', target.database) + '.' + quote('mysql', target.table)
  }
  const partialRevokes =
    (await database.exec("SHOW VARIABLES LIKE 'partial_revokes'")).rows[0]?.Value === 'ON'
  // MySQL's legacy database grants use wildcard matching even for backtick-quoted names.
  const pattern = partialRevokes ? target.database : target.database.replace(/[\\_%]/g, '\\$&')
  return quote('mysql', pattern) + '.*'
}

async function writeQuery(database: Database, request: AccountAction) {
  const account = accountSql(request.account)
  switch (request.action) {
    case 'create-user':
    case 'change-password': {
      const mode = String((await database.exec('SELECT @@SESSION.sql_mode AS mode')).rows[0].mode)
      const password = passwordSql(request.password, mode.split(',').includes('NO_BACKSLASH_ESCAPES'))
      if (request.action === 'create-user') return 'CREATE USER ' + account + ' IDENTIFIED BY ' + password
      const server = await version(database)
      const actual = String((await database.exec('SELECT CURRENT_USER() AS account')).rows[0].account)
      const isSelf = actual === request.account.user + '@' + request.account.host
      const value = /mariadb/i.test(server) ? 'PASSWORD(' + password + ')' : password
      return 'SET PASSWORD' + (isSelf ? '' : ' FOR ' + account) + ' = ' + value
    }
    case 'lock':
    case 'unlock':
      return 'ALTER USER ' + account + ' ACCOUNT ' + (request.action === 'lock' ? 'LOCK' : 'UNLOCK')
    case 'drop-user':
      return 'DROP USER ' + account
    case 'grant':
    case 'revoke': {
      if (!Array.isArray(request.privileges)) throw Error('Choose at least one privilege')
      const available =
        request.target?.scope === 'global'
          ? await supportedPrivileges(database)
          : request.target?.scope === 'database'
            ? databasePrivileges
            : tablePrivileges
      const privileges = [...new Set(request.privileges)]
      if (privileges.some((privilege) => !available.includes(privilege as never))) {
        throw Error('Choose privileges available for this scope')
      }
      const grant = request.action === 'grant'
      if ((grant && !privileges.length) || (!grant && !request.grantOption && !privileges.length)) {
        throw Error('Choose at least one privilege')
      }
      const scope = await grantScope(database, request.target)
      const rights = !grant && request.grantOption ? 'GRANT OPTION' : privileges.join(', ')
      return (
        (grant ? 'GRANT ' : 'REVOKE ') +
        rights +
        ' ON ' +
        scope +
        (grant ? ' TO ' : ' FROM ') +
        account +
        (grant && request.grantOption ? ' WITH GRANT OPTION' : '')
      )
    }
    case 'create-role':
    case 'drop-role':
    case 'grant-role':
    case 'revoke-role': {
      if (!serverRoles(await version(database))) throw Error('Role management requires MySQL 8 or later')
      if (request.action === 'create-role') return 'CREATE ROLE ' + account
      if (request.action === 'drop-role') return 'DROP ROLE ' + account
      if (request.action === 'grant-role') {
        return (
          'GRANT ' +
          accountSql(request.role) +
          ' TO ' +
          account +
          (request.adminOption ? ' WITH ADMIN OPTION' : '')
        )
      }
      if (request.action === 'revoke-role') return 'REVOKE ' + accountSql(request.role) + ' FROM ' + account
      throw Error('Unknown role operation')
    }
    default:
      throw Error('Unknown account operation')
  }
}

export async function changeAccount(database: Database, request: AccountAction) {
  requireMySQL(database)
  if (database.config.readOnly) throw Error('Connection is read-only')
  const statement = await writeQuery(database, request)
  try {
    await database.exec(statement)
  } catch (error) {
    if (request.action === 'create-user' || request.action === 'change-password') {
      const code = codeOf(error)
      if (code === 'ER_NOT_VALID_PASSWORD') throw Error('The password did not meet the server policy')
      if (accessDenied.test(code))
        throw Error('The current account does not have permission to manage this account')
      // Never forward a server error excerpt containing the submitted password.
      throw Error('The server rejected the account change' + (code ? ' (' + code + ')' : ''))
    }
    throw error
  }
}
