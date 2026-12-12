import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { MongoClient } from 'mongodb'
import Redis from 'ioredis'
import type { SchemaModel } from '../../shared/model'

async function launch(dir: string, file?: string) {
  const executablePath = process.env.KEEPER_TEST_BINARY
  return electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...(file ? [file] : [])],
    env: { ...process.env, KEEPER_USER_DATA: dir, XDG_CONFIG_HOME: dir } as Record<string, string>,
  })
}
async function connect(page: Page, url: string) {
  await page.getByRole('button', { name: 'Import URL' }).click()
  await page.getByRole('textbox', { name: 'Connection URL', exact: true }).fill(url)
  await page.getByRole('button', { name: 'Use URL' }).click()
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByText('Connected', { exact: true })).toBeVisible()
}
async function command(page: Page, label: string) {
  await page.getByRole('button', { name: 'Commands' }).click()
  await page.getByLabel('Search commands').fill(label)
  await page.getByRole('button', { name: new RegExp('^' + label) }).click()
}

test('opens and protects SQL files, inspects plans, searches history, and compares schemas', async () => {
  test.setTimeout(45000)
  const dir = await mkdtemp(join(tmpdir(), 'keeper-sql-tools-ui-'))
  const database = join(dir, 'dev.sqlite')
  const script = join(dir, 'project.sql')
  const modelFile = join(dir, 'target.keeper-model.json')
  const db = new DatabaseSync(database)
  db.exec('CREATE TABLE items(id INTEGER PRIMARY KEY, quantity INTEGER); INSERT INTO items VALUES (1, 2)')
  db.close()
  await writeFile(script, 'UPDATE items SET quantity = 10 WHERE id = 1;\n')
  const model: SchemaModel = {
    version: 1,
    engine: 'sqlite',
    name: 'Target fixture',
    positions: {},
    relationships: [],
    warnings: [],
    objects: [
      {
        entity: { schema: 'main', name: 'new_table', kind: 'table' },
        columns: [{ name: 'id', type: 'INTEGER' }],
        definitions: ['CREATE TABLE new_table (id INTEGER)'],
        indexes: [],
        constraints: [],
        triggers: [],
      },
    ],
  }
  await writeFile(modelFile, JSON.stringify(model))
  const app = await launch(dir, database)
  try {
    const page = await app.firstWindow()
    await expect(page.getByText('Connected', { exact: true })).toBeVisible()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, script)
    await command(page, 'Open SQL file')
    const editor = page.getByRole('textbox', { name: 'SQL editor' })
    await expect(editor).toContainText('UPDATE items')
    await page.getByRole('button', { name: 'Explain', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Estimated execution plan' })).toContainText('SEARCH items')
    await page.getByRole('button', { name: 'Close dialog' }).click()
    const check = new DatabaseSync(database)
    expect(check.prepare('SELECT quantity FROM items').get()?.quantity).toBe(2)
    check.close()

    await editor.fill('SELECT quantity FROM items;')
    await editor.press('Control+s')
    await expect.poll(() => readFile(script, 'utf8')).toContain('SELECT quantity FROM items;')
    await writeFile(script, 'SELECT 123 AS history_marker;\n')
    await editor.fill('SELECT 999;')
    await editor.press('Control+s')
    await expect(page.getByRole('alert')).toContainText('changed on disk')
    page.once('dialog', (prompt) => prompt.accept())
    await page.getByRole('button', { name: 'SQL file', exact: true }).click()
    await page.getByRole('button', { name: 'Reload from disk' }).click()
    await expect(editor).toContainText('history_marker')
    await page.getByRole('button', { name: 'Run SQL' }).click()
    await page.getByRole('button', { name: 'History', exact: true }).click()
    await expect(page.getByRole('button', { name: /SELECT 123 AS history_marker/ })).toBeVisible()
    await page.getByRole('searchbox', { name: 'Search recent query history' }).fill('nothing_matches')
    await expect(page.getByText('No matching queries.')).toBeVisible()
    await page.getByRole('searchbox', { name: 'Search recent query history' }).fill('history_marker')
    await expect(page.getByRole('button', { name: /SELECT 123 AS history_marker/ })).toBeVisible()

    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, modelFile)
    await command(page, 'Compare SQL schemas')
    await page.getByRole('button', { name: 'Capture live' }).first().click()
    await page.getByRole('button', { name: 'Open model…' }).last().click()
    await expect(page.getByText('1 added · 1 removed · 0 changed')).toBeVisible()
    await expect(page.getByText('Added · table new_table')).toBeVisible()
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('opens MongoDB documents and inspects indexes and aggregation results', async () => {
  const uri = process.env.KEEPER_TEST_MONGO
  test.skip(!uri, 'A disposable MongoDB server is required')
  const dir = await mkdtemp(join(tmpdir(), 'keeper-mongo-ui-'))
  const db = 'keeper_ui_' + randomUUID().replaceAll('-', '')
  const seed = new MongoClient(uri!)
  await seed.db(db).collection('catalog').insertOne({ label: 'keeper document' })
  const app = await launch(dir)
  try {
    const page = await app.firstWindow()
    await connect(page, uri!)
    await page.getByRole('navigation', { name: 'Databases', exact: true }).getByRole('button', { name: db, exact: true }).click()
    await page.getByRole('button', { name: 'catalog', exact: true }).click()
    await expect(page.getByLabel('MongoDB results')).toContainText('keeper document')
    await page.getByRole('button', { name: 'Explain find' }).click()
    await expect(page.getByLabel('MongoDB results')).toContainText('queryPlanner')
    await page.getByRole('button', { name: 'Indexes', exact: true }).click()
    await expect(page.getByLabel('MongoDB results')).toContainText('_id_')
    await page.getByRole('button', { name: 'Aggregation', exact: true }).click()
    await page.getByLabel('Aggregation pipeline').fill('[{"$count":"total"}]')
    await page.getByRole('button', { name: 'Run pipeline' }).click()
    await expect(page.getByLabel('MongoDB results')).toContainText('"total"')
  } finally {
    await app.close()
    await seed.db(db).dropDatabase()
    await seed.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('opens Redis keys, updates TTL, and switches to the native console', async () => {
  const uri = process.env.KEEPER_TEST_REDIS
  test.skip(!uri, 'A disposable Redis server is required')
  const dir = await mkdtemp(join(tmpdir(), 'keeper-redis-ui-'))
  const key = 'keeper_ui:' + randomUUID()
  const seed = new Redis(uri!)
  await seed.set(key, 'keeper value')
  const app = await launch(dir)
  try {
    const page = await app.firstWindow()
    await connect(page, uri!)
    const database = new URL(uri!).pathname.slice(1) || '0'
    if (database !== '0') {
      await page.getByLabel('Database number').fill(database)
      await page.getByRole('button', { name: 'Browse database', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Database ' + database, exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    await page.getByLabel('Key pattern').fill(key)
    await page.getByRole('button', { name: 'Scan keys' }).click()
    await page.getByRole('button', { name: key, exact: true }).click()
    await expect(page.getByLabel('Redis value')).toContainText('keeper value')
    await page.getByLabel('Expires in seconds').fill('120')
    await page.getByRole('button', { name: 'Set expiration' }).click()
    await expect(page.getByText(/^TTL \d+ s$/)).toBeVisible()
    await page.getByRole('button', { name: 'Console', exact: true }).click()
    await page.getByLabel('Command arguments (JSON array)').fill(JSON.stringify(['GET', key]))
    await page.getByRole('button', { name: 'Run command' }).click()
    await expect(page.getByLabel('Redis command result')).toContainText('keeper value')
  } finally {
    await app.close()
    await seed.del(key)
    seed.disconnect()
    await rm(dir, { recursive: true, force: true })
  }
})
