import { spawn } from 'node:child_process'
import { mkdtemp, open, rename, rm, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export function runDatabaseTool(
  tool: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv
    signal: AbortSignal
    input?: number
    output?: number
    credentials?: number
    secrets?: string[]
  },
) {
  return new Promise<void>((resolve, reject) => {
    options.signal.throwIfAborted()
    const stdio: ['ignore' | number, 'ignore' | number, 'pipe', number?] = [
      options.input ?? 'ignore',
      options.output ?? 'ignore',
      'pipe',
    ]
    if (options.credentials !== undefined) stdio.push(options.credentials)
    const child = spawn(tool, args, {
      stdio,
      env: options.env,
      signal: options.signal,
      killSignal: 'SIGKILL',
    })
    let stderr = ''
    let failure: NodeJS.ErrnoException | undefined
    child.stderr?.setEncoding('utf8').on('data', (data: string) => {
      stderr += data.slice(0, Math.max(0, 16384 - stderr.length))
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      failure = error
    })
    child.on('close', (code) => {
      if (options.signal.aborted) reject(Error('The database transfer was interrupted'))
      else if (failure?.code === 'ENOENT')
        reject(Error('Install ' + tool + ' and make it available on Keeper Studio’s PATH'))
      else if (failure) reject(failure)
      else if (code !== 0) {
        for (const secret of options.secrets || []) {
          if (secret) stderr = stderr.replaceAll(secret, '[redacted]')
        }
        reject(Error(stderr.trim() || tool + ' stopped before completion'))
      } else resolve()
    })
  })
}

export async function writeDatabaseDump(
  target: string,
  signal: AbortSignal,
  dump: (output: FileHandle) => Promise<void>,
) {
  const staging = await mkdtemp(join(dirname(target), '.keeper-backup-'))
  try {
    const file = join(staging, 'backup')
    const output = await open(file, 'wx', 0o600)
    let size: number
    try {
      await dump(output)
      signal.throwIfAborted()
      size = (await output.stat()).size
      if (!size) throw Error('The database tool did not produce a dump')
      await output.sync()
    } finally {
      await output.close()
    }
    signal.throwIfAborted()
    await rename(file, target)
    return size
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
