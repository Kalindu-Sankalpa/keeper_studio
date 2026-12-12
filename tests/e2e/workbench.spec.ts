import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

test('follows system appearance and saves and reopens a reverse-engineered schema model', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keeper-workbench-ui-'))
  const input = join(dir, 'library.sqlite')
  const output = join(dir, 'library.keeper-model.json')
  const script = join(dir, 'input.sql')
  await writeFile(
    script,
    'CREATE TABLE library_books (id INT PRIMARY KEY); INSERT INTO library_books VALUES(1);',
  )
  const db = new DatabaseSync(input)
  db.exec(
    'CREATE TABLE authors (id INTEGER PRIMARY KEY); CREATE TABLE books (id INTEGER PRIMARY KEY, author_id INTEGER REFERENCES authors(id));',
  )
  db.close()
  const executablePath = process.env.KEEPER_TEST_BINARY
  const dbUrl = pathToFileURL(input).href
  const app = await electron.launch({
    executablePath,
    args: executablePath ? [dbUrl] : ['.', dbUrl],
    env: { ...process.env, KEEPER_USER_DATA: dir, XDG_CONFIG_HOME: dir } as Record<string, string>,
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByText('Connected', { exact: true })).toBeVisible()
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.getByRole('button', { name: 'Appearance and theme' }).click()
    await page.getByRole('button', { name: 'Light', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.getByRole('button', { name: 'Appearance and theme' }).click()
    await page.getByRole('button', { name: 'System', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    await page.getByRole('button', { name: 'Reverse engineer', exact: true }).click()
    await expect(page.getByText('2 selected', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Build model' }).click()
    await expect(page.getByRole('img', { name: 'Entity relationship diagram' })).toBeVisible()
    await expect(page.getByText('Foreign keys (1)', { exact: true })).toBeVisible()
    const canvas = page.getByRole('img', { name: 'Entity relationship diagram' })
    const bounds = (await canvas.boundingBox())!
    await page.mouse.move(bounds.x + 65, bounds.y + 50)
    await page.mouse.down()
    await page.mouse.move(bounds.x + 104, bounds.y + 78, { steps: 6 })
    await page.mouse.up()
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, output)
    await page.getByRole('button', { name: 'Save model', exact: true }).click()
    await expect
      .poll(async () => {
        try {
          return JSON.parse(await readFile(output, 'utf8')).objects.length
        } catch {
          return 0
        }
      })
      .toBe(2)
    const model = JSON.parse(await readFile(output, 'utf8'))
    expect(Object.keys(model.positions)).toHaveLength(1)
    expect(model.relationships[0].fromColumn).toBe('author_id')
    await page.getByRole('button', { name: 'Close dialog' }).click()

    await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
    await expect(page.getByText('Disconnected', { exact: true })).toBeVisible()
    for (const [command, filePath] of [
      ['Open schema model', output],
      ['Import MySQL CREATE script', script],
    ]) {
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, filePath)
      await page.getByRole('button', { name: 'Commands' }).click()
      await page.getByLabel('Search commands').fill(command)
      await page.getByRole('button', { name: command, exact: true }).click()
      await expect(page.getByRole('img', { name: 'Entity relationship diagram' })).toBeVisible()
      if (filePath === script) await expect(page.getByText('Import notes (1)', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Close dialog' }).click()
    }
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('completes MySQL databases, cross-schema tables and alias columns and manages a user', async () => {
  const url = process.env.KEEPER_TEST_MYSQL_ADMIN
  test.skip(!url, 'A disposable MySQL administrator connection is required')
  test.setTimeout(45000)
  const dir = await mkdtemp(join(tmpdir(), 'keeper-mysql-workbench-ui-'))
  const executablePath = process.env.KEEPER_TEST_BINARY
  const app = await electron.launch({
    executablePath,
    args: executablePath ? [] : ['.'],
    env: { ...process.env, KEEPER_USER_DATA: dir, XDG_CONFIG_HOME: dir } as Record<string, string>,
  })
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Import URL' }).click()
    await page.getByRole('textbox', { name: 'Connection URL', exact: true }).fill(url!)
    await page.getByRole('button', { name: 'Use URL' }).click()
    if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') {
      await page.getByRole('button', { name: 'SSL/TLS' }).click()
      await page.getByLabel('Verify server certificate').uncheck()
    }
    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(page.getByText('Connected', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'New query', exact: true }).first().click()
    const editor = page.getByRole('textbox', { name: 'SQL editor' })
    await editor.fill(
      'CREATE TABLE IF NOT EXISTS keeper_lookup.customer_directory (customer_id INT, description VARCHAR(30));',
    )
    await page.getByRole('button', { name: 'Run SQL' }).click()
    await expect(page.locator('.results .empty')).toContainText('Statement completed.')

    await editor.fill('USE keeper_lo')
    await editor.press('Control+Space')
    await expect(
      page.locator('.cm-tooltip-autocomplete').getByRole('option', { name: /keeper_lookup/ }),
    ).toBeVisible()
    await editor.press('Escape')
    await editor.fill('SELECT * FROM keeper_lookup.customer_di')
    await editor.press('Control+Space')
    await expect(
      page.locator('.cm-tooltip-autocomplete').getByRole('option', { name: /customer_directory/ }),
    ).toBeVisible()
    await editor.press('Escape')
    await editor.fill('SELECT c.customer_i FROM keeper_lookup.customer_directory AS c')
    await editor.press('Home')
    for (let i = 0; i < 'SELECT c.customer_i'.length; i++) await editor.press('ArrowRight')
    await editor.press('Control+Space')
    await expect(
      page.locator('.cm-tooltip-autocomplete').getByRole('option', { name: /customer_id/ }),
    ).toBeVisible()
    await editor.press('Escape')

    await page.getByRole('navigation', { name: 'Databases', exact: true })
      .getByRole('button', { name: 'keeper_lookup', exact: true }).click()
    await expect(page.getByRole('button', { name: 'customer_directory', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Users and privileges' }).click()
    await page.getByRole('button', { name: 'New user' }).click()
    await page.getByLabel('User name', { exact: true }).fill('keeper_ui_workbench')
    await page.getByLabel('New password', { exact: true }).fill("FixtureOnly!07'\\secure")
    await page.getByRole('button', { name: 'Apply', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'keeper_ui_workbench@localhost' })).toBeVisible()
    await page.getByRole('button', { name: 'Privileges', exact: true }).click()
    await page.getByLabel('SELECT', { exact: true }).check()
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'Grant', exact: true }).click()
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('Grant SELECT')
    await page.getByRole('button', { name: 'Current grants' }).click()
    await expect(page.getByText(/GRANT SELECT ON/)).toBeVisible()
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: 'Drop user', exact: true }).click()
    await expect(page.getByRole('button', { name: /keeper_ui_workbench/ })).toHaveCount(0)
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
