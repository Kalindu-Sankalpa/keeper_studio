import { Client } from 'ssh2'
import { createServer, type Socket } from 'node:net'
import { readFileSync } from 'node:fs'
import type { Config } from '../shared/types'
export async function tunnel(c: Config) {
  const s = c.ssh,
    client = new Client(),
    sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    client.forwardOut('127.0.0.1', socket.remotePort || 0, c.host, c.port, (err, stream) => {
      if (err) {
        socket.destroy()
        return
      }
      stream.on('error', () => socket.destroy())
      socket.on('close', () => stream.destroy())
      socket.pipe(stream).pipe(socket)
    })
  })
  const close = () => {
    for (const s of sockets) s.destroy()
    if (server.listening) server.close()
    client.end()
  }
  try {
    if (!s.fingerprint.trim()) throw Error('Enter the trusted SSH host key SHA256 fingerprint')
    await new Promise<void>((resolve, reject) =>
      client
        .once('ready', resolve)
        .on('error', reject)
        .connect({
          host: s.host,
          port: s.port,
          username: s.username,
          readyTimeout: 15000,
          hostHash: 'sha256',
          hostVerifier: (hash: string) =>
            Buffer.from(hash, 'hex').toString('base64').replace(/=+$/, '') ===
            s.fingerprint
              .trim()
              .replace(/^SHA256:/, '')
              .replace(/=+$/, ''),
          ...(s.method === 'agent'
            ? { agent: process.env.SSH_AUTH_SOCK }
            : s.method === 'key'
              ? { privateKey: readFileSync(s.key), passphrase: s.passphrase }
              : { password: s.password }),
        }),
    )
    client.on('close', () => {
      if (server.listening) server.close()
      for (const s of sockets) s.destroy()
    })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    return { port: (server.address() as { port: number }).port, close }
  } catch (e) {
    close()
    throw e
  }
}
