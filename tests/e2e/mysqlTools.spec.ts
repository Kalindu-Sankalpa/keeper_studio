import { test, expect, _electron as electron } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseUrl } from '../../shared/types'
import { Database } from '../../electron/database'

test('connects to MySQL at the server level and manages databases from the sidebar', async () => {
  const uri = process.env.KEEPER_TEST_MYSQL_ADMIN
  test.skip(!uri, 'A disposable MySQL administrator connection is required')
  test.setTimeout(45000)
  const name = 'keeper_databases_' + randomUUID().replaceAll('-', '')
  const source = name + '_source'
  const target = name + '_target'
  const dir = await mkdtemp(join(tmpdir(), 'keeper-db-manager-ui-'))
  const dump = join(dir, 'database.sql')
  const config = parseUrl(uri!)
  if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') config.ssl.rejectUnauthorized = false
  const seed = new Database(config)
  const executablePath = process.env.KEEPER_TEST_BINARY
  try {
    await seed.open()
    await seed.exec('CREATE DATABASE ' + source)
    await seed.exec('CREATE TABLE ' + source + '.demo (id INT PRIMARY KEY)')
    await seed.exec('INSERT INTO ' + source + '.demo VALUES (42)')
    const app = await electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: { ...process.env, KEEPER_USER_DATA: dir, XDG_CONFIG_HOME: dir } as Record<string, string>,
    })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: 'Import URL' }).click()
      await page.getByRole('textbox', { name: 'Connection URL', exact: true }).fill(uri!)
      await page.getByRole('button', { name: 'Use URL' }).click()
      await expect(page.getByLabel('Database', { exact: true })).toHaveCount(0)
      if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') {
        await page.getByRole('button', { name: 'SSL/TLS' }).click()
        await page.getByLabel('Verify server certificate').uncheck()
      }
      await page.getByRole('button', { name: 'Connect', exact: true }).click()
      const sidebar = page.getByRole('navigation', { name: 'Databases', exact: true })
      await expect(sidebar.getByRole('button', { name: 'Server overview' })).toHaveAttribute('aria-pressed', 'true')
      await sidebar.getByRole('button', { name: source, exact: true }).click()
      await expect(page.getByRole('button', { name: 'demo', exact: true })).toBeVisible()
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
      }, dump)
      await page.getByRole('button', { name: 'Manage databases', exact: true }).click()
      const manager = page.getByRole('dialog', { name: 'Manage databases' })
      await manager.getByRole('button', { name: 'Export…', exact: true }).click()
      await expect(manager.getByRole('status')).toContainText('Saved')
      await manager.getByLabel('Database name', { exact: true }).fill(target)
      await manager.getByRole('button', { name: 'Create database', exact: true }).click()
      await expect(manager.getByRole('status')).toContainText('Created ' + target)
      await manager.getByRole('button', { name: 'Import…', exact: true }).click()
      await manager.getByRole('button', { name: 'Choose backup…' }).click()
      await expect(manager.getByRole('status')).toContainText('Imported into ' + target)
      expect((await seed.exec('SELECT id FROM ' + target + '.demo')).rows).toEqual([{ id: 42 }])

      await manager.getByRole('button', { name: 'Close dialog' }).click()
      await sidebar.getByRole('button', { name: target, exact: true }).click()
      await expect(sidebar.getByRole('button', { name: target, exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: 'Manage databases', exact: true }).click()
      await manager.getByRole('button', { name: 'Drop…', exact: true }).click()
      await expect(manager.getByRole('button', { name: 'Drop database' })).toBeDisabled()
      await manager.getByLabel('Type the database name to confirm').fill(target)
      await manager.getByRole('button', { name: 'Drop database' }).click()
      await expect(manager.getByRole('status')).toContainText('Dropped ' + target)
      await manager.getByRole('button', { name: 'Close dialog' }).click()
      await expect(sidebar.getByRole('button', { name: target, exact: true })).toHaveCount(0)
      await expect(sidebar.getByRole('button', { name: 'Server overview' })).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await app.close()
    }
  } finally {
    if (seed.my) {
      await seed.exec('DROP DATABASE IF EXISTS ' + target).catch(() => {})
      await seed.exec('DROP DATABASE IF EXISTS ' + source).catch(() => {})
      await seed.close()
    }
    await rm(dir, { recursive: true, force: true })
  }
})

test('backs up and restores a MySQL schema from the desktop and opens server diagnostics', async () => {
  const uri = process.env.KEEPER_TEST_MYSQL_ADMIN
  test.skip(!uri, 'A disposable MySQL administrator connection is required')
  test.setTimeout(45000)
  const tag = randomUUID().replaceAll('-', '')
  const source = 'keeper_ui_from_' + tag
  const target = 'keeper_ui_to_' + tag
  const dir = await mkdtemp(join(tmpdir(), 'keeper-mysql-tools-ui-'))
  const dump = join(dir, 'mysql-test.sql')
  const config = parseUrl(uri!)
  if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') config.ssl.rejectUnauthorized = false
  const db = new Database(config)
  const executablePath = process.env.KEEPER_TEST_BINARY
  try {
    await db.open()
    await db.exec('CREATE DATABASE ' + source)
    await db.exec('CREATE DATABASE ' + target)
    await db.exec('CREATE TABLE ' + source + '.demo (id INT PRIMARY KEY, note VARCHAR(50))')
    await db.exec('INSERT INTO ' + source + '.demo VALUES (1, ?)', ['round trip'])
    const app = await electron.launch({
      executablePath,
      args: executablePath ? [] : ['.'],
      env: { ...process.env, KEEPER_USER_DATA: dir, XDG_CONFIG_HOME: dir } as Record<string, string>,
    })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: 'Import URL' }).click()
      await page.getByRole('textbox', { name: 'Connection URL', exact: true }).fill(uri!)
      await page.getByRole('button', { name: 'Use URL' }).click()
      if (process.env.KEEPER_TEST_MYSQL_LOCAL_TLS === '1') {
        await page.getByRole('button', { name: 'SSL/TLS' }).click()
        await page.getByLabel('Verify server certificate').uncheck()
      }
      await page.getByRole('button', { name: 'Connect', exact: true }).click()
      await expect(page.getByText('Connected', { exact: true })).toBeVisible()

      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
        dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
      }, dump)
      await page.getByRole('button', { name: 'Backup and restore', exact: true }).click()
      const transfer = page.getByRole('dialog', { name: 'MySQL backup and restore' })
      await transfer.getByLabel('Source schema').selectOption(source)
      await transfer.getByRole('button', { name: 'Save SQL dump…' }).click()
      await expect(transfer.getByRole('status')).toContainText('mysql-test.sql')
      expect(await readFile(dump, 'utf8')).toContain('round trip')
      await transfer.getByRole('button', { name: 'Restore', exact: true }).click()
      await transfer.getByLabel('Default target schema').selectOption(target)
      await transfer.getByRole('button', { name: 'Choose SQL dump…' }).click()
      await expect(transfer.getByRole('button', { name: 'Choose SQL dump…' })).toBeEnabled()
      expect((await db.exec('SHOW TABLES IN ' + target)).rows).toHaveLength(0)

      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
      })
      await transfer.getByRole('button', { name: 'Choose SQL dump…' }).click()
      await expect(transfer.getByRole('status')).toContainText('Restored')
      expect((await db.exec('SELECT note FROM ' + target + '.demo')).rows).toEqual([{ note: 'round trip' }])
      await transfer.getByRole('button', { name: 'Close dialog' }).click()

      await page.getByRole('button', { name: 'Server diagnostics', exact: true }).click()
      const diagnostics = page.getByRole('dialog', { name: 'MySQL server diagnostics' })
      await expect(diagnostics.getByText('Connected threads')).toBeVisible()
      await diagnostics.getByRole('button', { name: 'Server variables', exact: true }).click()
      await diagnostics.getByRole('searchbox', { name: 'Filter server variables' }).fill('max_connections')
      await expect(diagnostics.getByRole('cell', { name: 'max_connections', exact: true })).toBeVisible()
      await diagnostics.getByRole('button', { name: 'Client connections', exact: true }).click()
      await expect(diagnostics.getByRole('columnheader', { name: 'Command' })).toBeVisible()
      await diagnostics.getByRole('button', { name: 'Statement timings', exact: true }).click()
      await expect(diagnostics.getByRole('columnheader', { name: 'Total seconds' })).toBeVisible()
      await diagnostics.getByRole('button', { name: 'Close dialog' }).click()
      await page.getByRole('button', { name: 'Read / write', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Read only', exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Backup and restore', exact: true }).click()
      await expect(transfer.getByRole('button', { name: 'Restore', exact: true })).toBeDisabled()
    } finally {
      await app.close()
    }
  } finally {
    if (db.my) {
      await db.exec('DROP DATABASE IF EXISTS ' + source).catch(() => {})
      await db.exec('DROP DATABASE IF EXISTS ' + target).catch(() => {})
      await db.close()
    }
    await rm(dir, { recursive: true, force: true })
  }
})
