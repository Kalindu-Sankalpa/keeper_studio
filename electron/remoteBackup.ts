import { mkdtemp, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { getCACertificates } from 'node:tls'
import { databaseName, mongoDatabaseName } from '../shared/databases'
import type { Config } from '../shared/types'
import { runDatabaseTool, writeDatabaseDump } from './databaseTools'

async function postgresTool(
  config: Config,
  port: number | undefined,
  name: string,
  signal: AbortSignal,
  archive: { input: FileHandle } | { output: FileHandle },
) {
  databaseName(name)
  const home = await mkdtemp(join(tmpdir(), 'keeper-postgres-'))
  try {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      LANG: 'C.UTF-8',
      PGHOST: config.host,
      PGHOSTADDR: port ? '127.0.0.1' : undefined,
      PGPORT: String(port || config.port),
      PGUSER: config.username || process.env.PGUSER || userInfo().username,
      PGDATABASE: name,
      PGCONNECT_TIMEOUT: '15',
      PGGSSENCMODE: 'disable',
      PGSSLMODE: !config.ssl.enabled ? 'disable' : config.ssl.rejectUnauthorized ? 'verify-full' : 'require',
    }
    if (config.password) {
      if (/[\x00\r\n]/.test(config.password)) throw Error('The PostgreSQL password file requires a single-line password')
      env.PGPASSFILE = join(home, 'pgpass')
      const password = config.password.replaceAll('\\', '\\\\').replaceAll(':', '\\:')
      await writeFile(env.PGPASSFILE, '*:*:*:*:' + password + '\n', { mode: 0o600 })
    }
    if (config.ssl.enabled) {
      env.PGSSLCERT = config.ssl.cert || undefined
      env.PGSSLKEY = config.ssl.key || undefined
      env.PGSSLROOTCERT = config.ssl.ca || undefined
      if (config.ssl.rejectUnauthorized && !env.PGSSLROOTCERT) {
        env.PGSSLROOTCERT = join(home, 'ca.pem')
        await writeFile(env.PGSSLROOTCERT, getCACertificates('default').join('\n'), { mode: 0o600 })
      }
    }
    const options = { env, signal, secrets: [config.password] }
    if ('output' in archive)
      await runDatabaseTool('pg_dump', ['--no-password', '--format=custom'], {
        ...options,
        output: archive.output.fd,
      })
    else
      await runDatabaseTool(
        'pg_restore',
        ['--no-password', '--dbname=postgresql:///' + encodeURIComponent(name), '--single-transaction', '--no-owner'],
        { ...options, input: archive.input.fd },
      )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

async function mongoTool(
  config: Config,
  name: string,
  signal: AbortSignal,
  archive: { input: FileHandle; source: string } | { output: FileHandle },
) {
  mongoDatabaseName(name)
  if ('input' in archive) mongoDatabaseName(archive.source)
  const home = await mkdtemp(join(tmpdir(), 'keeper-mongo-'))
  try {
    const auth = config.username
      ? encodeURIComponent(config.username) + ':' + encodeURIComponent(config.password) + '@'
      : ''
    const host = isIP(config.host) === 6 ? '[' + config.host + ']' : config.host
    const srv = config.mongo?.srv
    const uri = new URL((srv ? 'mongodb+srv://' : 'mongodb://') + auth + host + (srv ? '' : ':' + config.port))
    if (config.mongo?.authDatabase) uri.searchParams.set('authSource', config.mongo.authDatabase)
    uri.searchParams.set('tls', String(config.ssl.enabled))
    if (config.ssl.enabled) {
      if (config.ssl.ca) uri.searchParams.set('tlsCAFile', config.ssl.ca)
      if (config.ssl.cert) uri.searchParams.set('tlsCertificateKeyFile', config.ssl.cert)
      if (!config.ssl.rejectUnauthorized) uri.searchParams.set('tlsInsecure', 'true')
    }
    const credentials = join(home, 'connection.yml')
    await writeFile(credentials, 'uri: ' + JSON.stringify(uri.toString()) + '\n', { mode: 0o600 })
    const args = ['--config=' + credentials, '--archive']
    const options = {
      env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8' },
      signal,
      secrets: [uri.toString(), encodeURIComponent(config.password), config.password],
    }
    if ('output' in archive)
      await runDatabaseTool('mongodump', [...args, '--db=' + name], { ...options, output: archive.output.fd })
    else {
      args.push('--stopOnError', '--nsInclude=' + archive.source + '.*')
      if (archive.source !== name) args.push('--nsFrom=' + archive.source + '.*', '--nsTo=' + name + '.*')
      await runDatabaseTool('mongorestore', args, { ...options, input: archive.input.fd })
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

export function backupRemote(
  config: Config,
  port: number | undefined,
  name: string,
  target: string,
  signal: AbortSignal,
) {
  return writeDatabaseDump(target, signal, (output) =>
    config.engine === 'postgres'
      ? postgresTool(config, port, name, signal, { output })
      : mongoTool(config, name, signal, { output }),
  )
}

export function restoreRemote(
  config: Config,
  port: number | undefined,
  name: string,
  source: FileHandle,
  sourceDatabase: string | undefined,
  signal: AbortSignal,
) {
  if (config.readOnly) throw Error('This connection is read only')
  return config.engine === 'postgres'
    ? postgresTool(config, port, name, signal, { input: source })
    : mongoTool(config, name, signal, { input: source, source: sourceDatabase ?? name })
}
