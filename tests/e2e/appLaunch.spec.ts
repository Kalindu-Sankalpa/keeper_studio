import { test, expect, _electron as electron } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
test('opens SQLite, queries, edits, and exports from the desktop UI', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keeper-e2e-')),
    database = join(dir, 'demo file.sqlite'),
    output = join(dir, 'result.csv')
  const db = new DatabaseSync(database)
  db.exec("CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO books VALUES (1,'Original')")
  db.close()
  const executablePath = process.env.KEEPER_TEST_BINARY
  const dbUrl = pathToFileURL(database).href
  const launchArgs = executablePath ? [dbUrl] : ['.', dbUrl]
  if (process.env.KEEPER_TEST_NO_SANDBOX === '1') launchArgs.unshift('--no-sandbox')
  const app = await electron.launch({
    executablePath,
    args: launchArgs,
    env: { ...process.env, XDG_CONFIG_HOME: dir, KEEPER_USER_DATA: dir } as Record<string, string>,
    timeout: 20000,
  })
  test.setTimeout(45000)
  try {
    const page = await test.step('Wait for the first window', () => app.firstWindow({ timeout: 10000 }))
    page.setDefaultTimeout(7000)
    await expect(page.getByText('Connected', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'New query', exact: true }).first().click()
    await page.getByRole('textbox', { name: 'SQL editor' }).fill('SELECT * FROM books;')
    await page.getByRole('button', { name: 'Run SQL' }).click()
    await expect(page.getByText('Original', { exact: true })).toBeVisible()
    await test.step('Stub the native save dialog', () =>
      app.evaluate(({ dialog }, output) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: output })
      }, output))
    await page.getByRole('button', { name: 'Export results' }).click()
    await page.getByRole('button', { name: 'Choose destination' }).click()
    await expect(page.getByRole('status')).toContainText('1 rows exported')
    expect(await readFile(output, 'utf8')).toBe('"id","title"\r\n"1","Original"\r\n')
    await page.getByRole('button', { name: 'books', exact: true }).click()
    await page.getByText('Original', { exact: true }).dblclick()
    const editor = page.locator('.tabulator-cell.tabulator-editing input[type="text"]')
    await editor.fill('Revised')
    await editor.press('Enter')
    await page.getByRole('button', { name: 'Preview SQL' }).click()
    await expect(page.getByRole('dialog')).toContainText('UPDATE "main"."books"')
    await page.getByRole('dialog').getByRole('button', { name: 'Apply changes' }).click()
    await expect(page.getByText('Revised', { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const check = new DatabaseSync(database)
    try {
      expect(check.prepare('SELECT title FROM books').get()?.title).toBe('Revised')
    } finally {
      check.close()
    }
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('restores a saved profile across desktop restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keeper-profile-'))
  const executablePath = process.env.KEEPER_TEST_BINARY
  const env = { ...process.env, XDG_CONFIG_HOME: dir, KEEPER_USER_DATA: dir } as Record<string, string>
  const launch = () =>
    electron.launch({ executablePath, args: executablePath ? [] : ['.'], env, timeout: 20000 })
  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    app = await launch()
    const page = await app.firstWindow({ timeout: 10000 })
    await page.getByRole('button', { name: 'Import URL' }).click()
    await page.getByRole('textbox', { name: 'Connection URL', exact: true }).fill('postgresql://keeper@db.example.test/example')
    await page.getByRole('button', { name: 'Use URL' }).click()
    await page.getByLabel('Connection name').fill('Keyring profile')
    await expect(page.getByLabel('Database', { exact: true })).toHaveCount(0)
    await page.getByLabel('Password', { exact: true }).fill('ephemeral-password-fixture')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('status')).toBeVisible()
    const keyring = (await page.getByRole('status').textContent())?.includes('Connection saved')
    test.info().annotations.push({
      type: 'credential storage',
      description: keyring ? 'System keyring' : 'Profile-only fallback',
    })
    await app.close()
    app = await launch()
    const reopened = await app.firstWindow({ timeout: 10000 })
    await reopened.getByRole('button', { name: /Keyring profile/ }).click()
    await expect(reopened.getByLabel('Host', { exact: true })).toHaveValue('db.example.test')
    await expect(reopened.getByLabel('User', { exact: true })).toHaveValue('keeper')
    await expect(reopened.getByLabel('Password', { exact: true })).toHaveValue(
      keyring ? 'ephemeral-password-fixture' : '',
    )
    const database = new DatabaseSync(join(dir, executablePath ? 'Keeper Studio/studio.db' : 'studio.db'), {
      readOnly: true,
    })
    try {
      const row = database.prepare('SELECT data,secret FROM connections').get()
      expect(row?.data).not.toContain('ephemeral-password-fixture')
      expect(JSON.parse(String(row?.data))).toMatchObject({ database: '', maintenanceDatabase: 'example' })
      expect(Boolean(row?.secret)).toBe(keyring)
    } finally {
      database.close()
    }
  } finally {
    await app?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('creates schema, filters rows, streams full results and restores a workspace', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keeper-audit-ui-'))
  const database = join(dir, 'audit.sqlite')
  const output = join(dir, 'full.csv')
  const db = new DatabaseSync(database)
  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id), tag TEXT);
    INSERT INTO parent VALUES (1);
    INSERT INTO child VALUES (1, 1, 'keep'), (2, null, 'hide'), (3, 1, 'keep');
  `)
  db.close()
  const executablePath = process.env.KEEPER_TEST_BINARY
  const profile = executablePath ? join(dir, 'Keeper Studio') : dir
  await mkdir(profile, { recursive: true })
  const legacy = new DatabaseSync(join(profile, 'studio.db'))
  legacy.exec(`
    CREATE TABLE connections(id TEXT PRIMARY KEY, data TEXT NOT NULL, secret BLOB, last_used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE saved_queries(id TEXT PRIMARY KEY, name TEXT NOT NULL, sql TEXT NOT NULL);
    CREATE TABLE history(id INTEGER PRIMARY KEY, sql TEXT NOT NULL, connection TEXT NOT NULL, time INTEGER NOT NULL);
    INSERT INTO saved_queries VALUES ('original-query', 'Legacy query', 'SELECT 1');
    PRAGMA user_version=1;
  `)
  legacy.close()

  const dbUrl = pathToFileURL(database).href
  const launch = () =>
    electron.launch({
      executablePath,
      args: executablePath ? [dbUrl] : ['.', dbUrl],
      env: { ...process.env, XDG_CONFIG_HOME: dir, KEEPER_USER_DATA: dir } as Record<string, string>,
      timeout: 20000,
    })
  let app: Awaited<ReturnType<typeof launch>> | undefined
  try {
    app = await launch()
    const page = await app.firstWindow({ timeout: 10000 })
    await expect(page.getByText('Connected', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Create table', exact: true }).click()
    await page.getByLabel('Table name').fill('created_in_ui')
    await page.getByRole('button', { name: 'Apply schema change' }).click()
    await expect(page.getByRole('button', { name: 'created_in_ui', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'child', exact: true }).click()
    await expect(page.getByText('hide', { exact: true })).toBeVisible()
    await page.getByLabel('Filter column 1', { exact: true }).selectOption('tag')
    await page.getByLabel('Filter value 1', { exact: true }).fill('keep')
    await page.getByRole('button', { name: /Filter rule/ }).click()
    await page.getByLabel('Filter column 2', { exact: true }).selectOption('id')
    await page.getByLabel('Filter operator 2', { exact: true }).selectOption('>')
    await page.getByLabel('Filter value 2', { exact: true }).fill('1')
    await page.getByRole('button', { name: 'Filter', exact: true }).click()
    await expect(page.getByText('1 rows on page')).toBeVisible()
    await expect(page.getByText('hide', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Commands' }).click()
    await page.getByRole('textbox', { name: 'Search commands' }).fill('relationship')
    await page.getByRole('button', { name: 'Open relationship diagram' }).click()
    await expect(page.getByRole('img', { name: 'Entity relationship diagram' })).toBeVisible()
    await expect(page.getByText('Foreign keys (1)', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Close dialog' }).click()

    await page.getByRole('button', { name: 'New query', exact: true }).first().click()
    const editor = page.getByRole('textbox', { name: 'SQL editor' })
    const sql =
      'WITH RECURSIVE series(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM series WHERE n < 10001) SELECT n FROM series;'
    await editor.fill(sql)
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, output)
    await page.getByRole('button', { name: 'Run to file' }).click()
    await page.getByRole('button', { name: 'Choose destination' }).click()
    await expect(page.getByRole('status')).toContainText('10001 rows exported')
    expect((await readFile(output, 'utf8')).trim().split('\r\n').at(-1)).toBe('"10001"')

    await page.getByRole('button', { name: 'Save query', exact: true }).click()
    await page.getByLabel('Query name').fill('Series test')
    await page.getByLabel('Folder', { exact: true }).fill('Regression')
    await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('button', { name: 'Saved queries', exact: true }).click()
    await expect(page.getByText('Regression', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Legacy query', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Pin Series test' }).click()
    await expect(page.getByText('★ Pinned', { exact: true })).toBeVisible()
    await app.close()
    app = await launch()
    const restored = await app.firstWindow({ timeout: 10000 })
    await expect(restored.getByText('Connected', { exact: true })).toBeVisible()
    await expect(restored.getByRole('textbox', { name: 'SQL editor' })).toHaveText(sql)
    await expect(restored.getByRole('button', { name: 'Close child' })).toBeVisible()
  } finally {
    await app?.close()
    await rm(dir, { recursive: true, force: true })
  }
})
