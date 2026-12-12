import { mkdtemp, open, rm, unlink, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runDatabaseTool, writeDatabaseDump } from './databaseTools'
import type { MysqlBackupOptions } from '../shared/mysqlTools'
import type { Config } from '../shared/types'

export function validateMysqlSchema(schema: string) {
  if (typeof schema !== 'string' || !schema.trim() || /[\x00\r\n]/.test(schema))
    throw Error('Choose a MySQL schema')
}

export function validateMysqlTools(config: Config) {
  if (config.engine !== 'mysql') throw Error('Connect to MySQL first')
  if (config.ssh.enabled && config.ssl.enabled && config.ssl.rejectUnauthorized)
    throw Error('MySQL dump and restore require a direct connection when TLS verifies the server hostname')
}

function option(value: string) {
  const escaped = value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t')
    .replaceAll('\b', '\\b')
  return '"' + escaped + '"'
}

function connectionOptions(config: Config, forwardPort: number | undefined, maria: boolean) {
  const tls = config.ssl
  const values: Record<string, string> = {
    protocol: 'TCP',
    host: forwardPort ? '127.0.0.1' : config.host,
    port: String(forwardPort || config.port),
    user: config.username,
    password: config.password,
    'default-character-set': 'utf8mb4',
  }
  if (maria) {
    values.ssl = tls.enabled ? '1' : '0'
    if (tls.enabled) values['ssl-verify-server-cert'] = tls.rejectUnauthorized ? '1' : '0'
  } else values['ssl-mode'] = !tls.enabled ? 'DISABLED' : tls.rejectUnauthorized ? 'VERIFY_IDENTITY' : 'REQUIRED'
  if (tls.enabled) {
    if (tls.ca) values['ssl-ca'] = tls.ca
    if (tls.cert) values['ssl-cert'] = tls.cert
    if (tls.key) values['ssl-key'] = tls.key
  }
  return (
    '[client]\n' +
    Object.entries(values)
      .map(([key, value]) => key + '=' + option(value))
      .join('\n') +
    '\n'
  )
}

async function withCredentials<T>(
  config: Config,
  forwardPort: number | undefined,
  maria: boolean,
  task: (fd: number, home: string) => Promise<T>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'keeper-mysql-'))
  const file = join(directory, 'connection.cnf')
  let handle: FileHandle | undefined
  try {
    handle = await open(file, 'wx+', 0o600)
    // Only the inherited descriptor remains open while the credentials are in use.
    await unlink(file)
    await handle.writeFile(connectionOptions(config, forwardPort, maria), 'utf8')
    return await task(handle.fd, directory)
  } finally {
    await handle?.close()
    await rm(directory, { recursive: true, force: true })
  }
}

function runClient(
  tool: 'mysql' | 'mysqldump',
  args: string[],
  streams: { input?: number; output?: number },
  config: Config,
  forwardPort: number | undefined,
  signal: AbortSignal,
  maria = false,
) {
  const executable = maria ? (tool === 'mysql' ? 'mariadb' : 'mariadb-dump') : tool
  return withCredentials(config, forwardPort, maria, (fd, home) =>
    runDatabaseTool(executable, ['--defaults-file=/proc/self/fd/3', ...args], {
      ...streams,
      credentials: fd,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        LANG: 'C.UTF-8',
        MYSQL_TEST_LOGIN_FILE: join(home, '.mylogin.cnf'),
      },
      secrets: [config.password],
      signal,
    }),
  )
}

export async function backupMysql(
  config: Config,
  forwardPort: number | undefined,
  target: string,
  options: MysqlBackupOptions,
  signal: AbortSignal,
  maria = false,
) {
  validateMysqlTools(config)
  validateMysqlSchema(options.schema)
  if (!['structure-data', 'structure', 'data'].includes(options.contents))
    throw Error('Choose what to include')
  const args = [
    '--single-transaction',
    '--quick',
    '--skip-lock-tables',
    '--skip-add-locks',
    '--skip-add-drop-table',
    '--hex-blob',
    '--no-tablespaces',
  ]
  if (!maria) args.push('--set-gtid-purged=OFF', '--skip-column-statistics')
  if (options.contents === 'structure') args.push('--no-data')
  if (options.contents === 'data') args.push('--no-create-info', '--skip-triggers')
  else {
    if (options.routines) args.push('--routines')
    if (options.events) args.push('--events')
  }
  args.push('--', options.schema)
  return writeDatabaseDump(target, signal, (output) =>
    runClient('mysqldump', args, { output: output.fd }, config, forwardPort, signal, maria),
  )
}

export async function restoreMysql(
  config: Config,
  forwardPort: number | undefined,
  source: FileHandle,
  schema: string,
  signal: AbortSignal,
  maria = false,
) {
  validateMysqlTools(config)
  validateMysqlSchema(schema)
  if (config.readOnly) throw Error('This connection is read only')
  await runClient(
    'mysql',
    [
      '--batch',
      '--binary-mode',
      '--local-infile=0',
      '--connect-timeout=15',
      '--max-allowed-packet=1G',
      '--database=' + schema,
    ],
    { input: source.fd },
    config,
    forwardPort,
    signal,
    maria,
  )
}
