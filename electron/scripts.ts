import { createHash, randomUUID } from 'node:crypto'
import { chmod, open, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const limit = 20 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true })
const writes = new Set<string>()
const revision = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const conflict = 'This SQL file changed on disk. Reload from disk or use Save SQL as.'

export function sqlExtension(path: string) {
  if (!/\.sql$/i.test(path)) throw Error('Choose a .sql file')
}
export async function readScript(path: string) {
  if ((await realpath(path)) !== path) throw Error('The SQL file moved. Open it again.')
  if (!(await stat(path)).isFile()) throw Error('Choose a regular SQL file')
  const handle = await open(path, 'r')
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > limit) throw Error('Choose a SQL file up to 20 MB')
    const buffer = Buffer.alloc(stats.size + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== stats.size) throw Error('The SQL file changed while reading. Try again.')
    const bytes = buffer.subarray(0, length)
    let text: string
    try {
      text = utf8.decode(bytes)
    } catch {
      throw Error('The SQL file must use UTF-8 encoding')
    }
    return {
      sql: text.replaceAll('\r\n', '\n'),
      revision: revision(bytes),
      bom: bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      crlf: text.includes('\r\n'),
      mode: stats.mode & 0o777,
    }
  } finally {
    await handle.close()
  }
}
export async function saveScript(path: string, sql: string, expected?: string) {
  sqlExtension(path)
  if (Buffer.byteLength(sql) > limit) throw Error('SQL files must be 20 MB or smaller')
  if (writes.has(path)) throw Error('Wait for the file save to finish')
  writes.add(path)
  const temp = join(dirname(path), '.keeper-' + randomUUID() + '.tmp')
  try {
    if ((await realpath(dirname(path))) !== dirname(path)) throw Error('The SQL file moved. Open it again.')
    let current: Awaited<ReturnType<typeof readScript>> | undefined
    try {
      await stat(path)
      current = await readScript(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (expected !== undefined && current?.revision !== expected) throw Error(conflict)
    const contents = Buffer.from(
      (current?.bom ? '\ufeff' : '') + (current?.crlf ? sql.replace(/\r?\n/g, '\r\n') : sql),
    )
    if (contents.length > limit) throw Error('SQL files must be 20 MB or smaller')
    await writeFile(temp, contents, { mode: current?.mode ?? 0o600, flag: 'wx' })
    if (current) await chmod(temp, current.mode)
    const latest = await readScript(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (current?.revision !== latest?.revision) throw Error(conflict)
    await rename(temp, path)
    return { name: basename(path), revision: revision(contents) }
  } finally {
    await unlink(temp).catch(() => {})
    writes.delete(path)
  }
}
