import { fork } from 'node:child_process'
import { join } from 'node:path'
import { tunnel } from './tunnel'
import type { QueryExecution } from '../shared/api'
import type { Config, Row } from '../shared/types'
function worker(path: string) {
  const child = fork(path, [], {
    execPath: process.execPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    serialization: 'advanced',
    silent: true,
  })
  child.stderr?.pipe(process.stderr)
  child.stdout?.pipe(process.stdout)
  let seq = 0,
    closed = false
  const pending = new Map<number, { resolve: (x: any) => void; reject: (e: Error) => void }>()
  child.on('message', ({ id, error, result }: any) => {
    const job = pending.get(id)
    pending.delete(id)
    if (error) job?.reject(Error(error))
    else job?.resolve(result)
  })
  const fail = () => {
    closed = true
    for (const job of pending.values()) job.reject(Error('Database session interrupted'))
    pending.clear()
  }
  child.on('exit', fail)
  child.on('error', fail)
  return {
    call(op: string, args: Row = {}): Promise<any> {
      return new Promise((resolve, reject) => {
        if (closed) return reject(Error('Reconnect to the database'))
        const id = ++seq
        pending.set(id, { resolve, reject })
        child.send({ id, op, args }, (error) => {
          if (error) {
            pending.delete(id)
            reject(error)
          }
        })
      })
    },
    stop() {
      fail()
      child.kill('SIGKILL')
    },
  }
}
export class Session {
  private process: ReturnType<typeof worker>
  private forward?: Awaited<ReturnType<typeof tunnel>>
  private forwardPort?: number
  info: Row = {}
  busy = ''
  private canceling = false
  private transactionOwner = ''
  private runningTab = ''
  private externalJob?: AbortController
  private closed = false
  private idleWaiters = new Set<() => void>()
  get hasTransaction() {
    return Boolean(this.transactionOwner)
  }
  get hasExternalJob() {
    return Boolean(this.externalJob)
  }
  constructor(
    readonly config: Config,
    private workerPath = join(__dirname, 'worker.cjs'),
  ) {
    this.process = worker(workerPath)
  }
  async open() {
    try {
      if (this.config.ssh.enabled && this.config.engine !== 'sqlite') {
        this.forward = await tunnel(this.config)
        this.forwardPort = this.forward.port
      }
      this.info = await this.process.call('open', { config: this.config, forwardPort: this.forwardPort })
    } catch (e) {
      this.close()
      throw e
    }
  }
  async call(op: string, args: Row) {
    if (this.closed) throw Error('Reconnect to the database')
    if (this.busy || this.canceling) throw Error('Wait for the current operation')
    const tab = op === 'query' ? String(args.tabId || 'query') : ''
    if (this.transactionOwner && this.transactionOwner !== tab) {
      throw Error('Commit or roll back the open transaction in its query tab first')
    }
    this.busy = op
    this.runningTab = tab
    try {
      const response = await this.process.call(op, args)
      if (op === 'query') {
        const query = response as QueryExecution
        this.transactionOwner = query.transaction === 'idle' ? '' : tab
      }
      return response
    } finally {
      this.runningTab = ''
      if (this.busy === op) this.busy = ''
      this.wakeReaders()
    }
  }
  async browse(op: 'catalog' | 'structure' | 'page', args: Row) {
    // Restoring multiple table panes can request metadata and pages at the same time.
    // Recheck the transaction owner in call() after the current operation has ended.
    while (!this.closed && (this.busy || this.canceling)) {
      await new Promise<void>((resolve) => this.idleWaiters.add(resolve))
    }
    return this.call(op, args)
  }
  private wakeReaders() {
    if (!this.closed && (this.busy || this.canceling)) return
    for (const ready of this.idleWaiters) ready()
    this.idleWaiters.clear()
  }
  async runExternal<T>(task: (port: number | undefined, signal: AbortSignal) => Promise<T>) {
    if (this.busy || this.canceling) throw Error('Wait for the current operation')
    if (this.hasTransaction) throw Error('Commit or roll back the open transaction before continuing')
    const job = new AbortController()
    this.externalJob = job
    this.busy = 'external transfer'
    try {
      return await task(this.forwardPort, job.signal)
    } finally {
      this.externalJob = undefined
      this.busy = ''
      this.wakeReaders()
    }
  }
  cancelExternal() {
    if (!this.externalJob) return false
    this.externalJob.abort()
    return true
  }
  async cancel(tabId?: string) {
    if (this.busy !== 'query' || this.canceling || (tabId && this.runningTab !== tabId)) return false
    if (this.config.engine === 'sqlite') {
      if (this.config.database === ':memory:') throw Error('Cancelling would close the in-memory database')
      this.busy = 'reconnecting'
      this.transactionOwner = ''
      this.process.stop()
      this.process = worker(this.workerPath)
      try {
        this.info = await this.process.call('open', { config: this.config, forwardPort: this.forwardPort })
      } finally {
        this.busy = ''
        this.wakeReaders()
      }
    } else {
      this.canceling = true
      const control = worker(this.workerPath)
      try {
        await control.call('open', { config: this.config, forwardPort: this.forwardPort })
        if (this.busy !== 'query') return false
        const result = await control.call('serverCancel', { pid: this.info.pid })
        if (this.config.engine === 'postgres' && !Object.values(result.rows[0] || {})[0]) return false
      } finally {
        control.stop()
        this.canceling = false
        this.wakeReaders()
      }
    }
    return true
  }
  close() {
    this.closed = true
    this.wakeReaders()
    this.cancelExternal()
    this.process.stop()
    this.forward?.close()
  }
}
