export interface AccountName {
  user: string
  host: string
}
export interface DatabaseAccount extends AccountName {
  plugin: string
  locked?: boolean
  current: boolean
}
export type GrantTarget =
  | { scope: 'global' }
  | { scope: 'database'; database: string }
  | { scope: 'table'; database: string; table: string }

export const tablePrivileges = [
  'ALTER',
  'CREATE',
  'CREATE VIEW',
  'DELETE',
  'DROP',
  'INDEX',
  'INSERT',
  'REFERENCES',
  'SELECT',
  'SHOW VIEW',
  'TRIGGER',
  'UPDATE',
] as const
export const databasePrivileges = [
  ...tablePrivileges,
  'ALTER ROUTINE',
  'CREATE ROUTINE',
  'CREATE TEMPORARY TABLES',
  'EVENT',
  'EXECUTE',
  'LOCK TABLES',
] as const

export interface AccountDirectory {
  accounts: DatabaseAccount[]
  privileges: string[]
  roles: boolean
  listingRestricted: boolean
}

export type AccountAction =
  | { action: 'create-user' | 'change-password'; account: AccountName; password: string }
  | { action: 'lock' | 'unlock' | 'drop-user' | 'create-role' | 'drop-role'; account: AccountName }
  | {
      action: 'grant' | 'revoke'
      account: AccountName
      target: GrantTarget
      privileges: string[]
      grantOption: boolean
    }
  | { action: 'grant-role' | 'revoke-role'; account: AccountName; role: AccountName; adminOption: boolean }
