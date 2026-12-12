import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

test('tiles editors independently, routes keyboard commands, and restores the layout', async () => {
  test.setTimeout(45000)
  const dir = await mkdtemp(join(tmpdir(), 'keeper-tiles-'))
  const file = join(dir, 'tiles.sqlite')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE employees (id INTEGER PRIMARY KEY)')
  db.close()
  const executablePath = process.env.KEEPER_TEST_BINARY
  const launch = () =>
    electron.launch({
      executablePath,
      args: executablePath ? [file] : ['.', file],
      env: { ...process.env, KEEPER_USER_DATA: dir, XDG_CONFIG_HOME: dir } as Record<string, string>,
    })
  let app = await launch()
  try {
    const page = await app.firstWindow()
    await expect(page.getByText('Connected', { exact: true })).toBeVisible()
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const bar = page.getByRole('navigation', { name: 'Workspace tabs' })
    const newTab = bar.getByRole('button', { name: 'New query', exact: true })
    const editor = page.getByRole('textbox', { name: 'SQL editor' })
    await newTab.click()
    await editor.fill('SELECT 11 AS first_result;\n-- readable comment')
    await editor.press('Control+a')
    const selection = page.locator('.cm-keeper-selected').first()
    await expect(selection).toHaveCSS('background-color', 'rgb(56, 52, 85)')
    await expect(page.locator('.cm-selectionLayer')).toHaveCSS('visibility', 'hidden')
    await expect(page.locator('.cm-scroller')).toHaveCSS('mask-image', 'none')
    expect((await selection.boundingBox())!.width).toBeLessThan((await editor.boundingBox())!.width / 2)
    await page.getByRole('button', { name: 'Workspace layout' }).focus()
    await expect(selection).toHaveCSS('background-color', 'rgb(46, 43, 70)')
    await editor.press('Control+a')
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(selection).toHaveCSS('background-color', 'rgb(225, 211, 247)')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(selection).toHaveCSS('background-color', 'rgb(56, 52, 85)')

    await newTab.click()
    await editor.fill('SELECT 22 AS second_result;')
    await bar.getByRole('button', { name: /^Query 1/ }).click()
    await bar.getByRole('button', { name: /^Query 2/ }).click({ button: 'right' })
    await page.getByRole('button', { name: 'Show in split' }).click()
    const pane = (title: string) => page.getByRole('region', { name: title, exact: true })
    const first = pane('Query 1')
    const second = pane('Query 2')
    await expect(editor).toHaveCount(2)
    expect((await first.boundingBox())!.x).toBeLessThan((await second.boundingBox())!.x)
    expect((await first.boundingBox())!.y).toBe((await second.boundingBox())!.y)

    await first.getByRole('textbox', { name: 'SQL editor' }).press('Control+Enter')
    await expect(first.getByText('first_result', { exact: true })).toBeVisible()
    await expect(second.getByText('Run a query to see its results.')).toBeVisible()
    await second.getByRole('textbox', { name: 'SQL editor' }).press('Control+Enter')
    await expect(second.getByText('second_result', { exact: true })).toBeVisible()
    await second.getByRole('textbox', { name: 'SQL editor' }).press('Control+s')
    const saved = page.getByRole('dialog', { name: 'Save query' })
    await expect(saved.getByLabel('Query name')).toHaveValue('Query 2')
    await saved.getByRole('button', { name: 'Close dialog' }).click()

    async function layout(name: string) {
      await page.getByRole('button', { name: 'Workspace layout', exact: true }).click()
      await page.getByRole('dialog', { name: 'Workspace layout' }).getByRole('button', { name }).click()
    }
    await layout('Stacked')
    expect((await first.boundingBox())!.y).toBeLessThan((await second.boundingBox())!.y)
    expect((await first.boundingBox())!.x).toBe((await second.boundingBox())!.x)
    await layout('Four-pane grid')
    await pane('Empty pane 3').getByRole('button', { name: 'New query in pane' }).click()
    await pane('Empty pane 4').getByRole('button', { name: 'New query in pane' }).click()
    await expect(editor).toHaveCount(4)
    await page.setViewportSize({ width: 900, height: 690 })
    await expect
      .poll(async () => (await first.locator('.cm-scroller').boundingBox())?.height)
      .toBeGreaterThan(55)
    const third = pane('Query 3')
    await third.getByRole('textbox', { name: 'SQL editor' }).fill('SELECT 33 AS keep_draft;')
    await page.getByLabel('Tab in pane 1').selectOption({ label: 'Query 3' })
    await expect(third.getByLabel('Tab in pane 1')).toBeVisible()
    await expect(first.getByLabel('Tab in pane 3')).toBeVisible()

    await page.getByRole('button', { name: 'employees', exact: true }).click()
    await expect(pane('employees').getByLabel('Tab in pane 1')).toBeVisible()
    await expect(pane('employees').getByRole('grid')).toBeVisible()
    await expect(editor).toHaveCount(3)
    await bar.getByRole('button', { name: /^Query 3/ }).click()
    await expect(editor).toHaveCount(4)
    await expect(third.getByRole('textbox', { name: 'SQL editor' })).toContainText('keep_draft')
    await bar.getByRole('button', { name: 'Close Query 4' }).click()
    await expect(pane('Empty pane 4')).toBeVisible()
    await page.waitForFunction(() =>
      Object.keys(localStorage).some((key) => {
        if (!key.startsWith('keeper-workspace-v1:')) return false
        const saved = JSON.parse(localStorage.getItem(key) || '{}')
        return saved.layout === 'grid' && saved.paneIds?.[0] === saved.tabId && saved.paneIds?.[3] === ''
      }),
    )
    await app.close()
    app = await launch()
    const restored = await app.firstWindow()
    await expect(restored.getByRole('region', { name: 'Query 3' }).getByLabel('Tab in pane 1')).toBeVisible()
    await expect(
      restored.getByRole('region', { name: 'Query 3' }).getByRole('textbox', { name: 'SQL editor' }),
    ).toContainText('keep_draft')
    await expect(restored.getByRole('region', { name: 'Empty pane 4' })).toBeVisible()
    await restored.getByRole('button', { name: 'Workspace layout' }).click()
    await restored.getByRole('button', { name: 'Single pane', exact: true }).click()
    const single = restored.getByRole('textbox', { name: 'SQL editor' })
    await expect(single).toHaveCount(1)
    await expect(single).toContainText('keep_draft')
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('docks tables by dragging tabs and resizes mixed panes with both dividers', async () => {
  test.setTimeout(45000)
  const dir = await mkdtemp(join(tmpdir(), 'keeper-mixed-tiles-'))
  const file = join(dir, 'mixed.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE employees (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO employees VALUES (1, 'Ada');
    CREATE TABLE departments (id INTEGER PRIMARY KEY, title TEXT);
    INSERT INTO departments VALUES (1, 'Engineering');
  `)
  db.close()
  const executablePath = process.env.KEEPER_TEST_BINARY
  const launch = () =>
    electron.launch({
      executablePath,
      args: executablePath ? [file] : ['.', file],
      env: { ...process.env, KEEPER_USER_DATA: dir, XDG_CONFIG_HOME: dir } as Record<string, string>,
    })
  let app = await launch()
  try {
    const page = await app.firstWindow()
    await expect(page.getByText('Connected', { exact: true })).toBeVisible()
    await page.setViewportSize({ width: 1300, height: 820 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const bar = page.getByRole('navigation', { name: 'Workspace tabs' })
    const tab = (name: string) =>
      bar.locator('.tab').filter({ has: page.getByRole('button', { name, exact: true }) })
    const pane = (name: string) => page.getByRole('region', { name, exact: true })
    await bar.getByRole('button', { name: 'New query', exact: true }).click()
    await page.getByRole('textbox', { name: 'SQL editor' }).fill('SELECT 42;')
    await page.locator('#studio-sidebar').getByRole('button', { name: 'employees', exact: true }).click()
    await expect(page.getByText('Ada', { exact: true })).toBeVisible()
    const single = page.locator('.workspace-pane')
    const box = (await single.boundingBox())!
    await bar
      .locator('.tab')
      .filter({ hasText: 'Query 1' })
      .dragTo(single, {
        targetPosition: { x: box.width - 30, y: box.height / 2 },
      })
    const employees = pane('employees')
    const query = pane('Query 1')
    await expect(employees.getByLabel('Tab in pane 1')).toBeVisible()
    await expect(query.getByLabel('Tab in pane 2')).toBeVisible()
    await expect(query.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 42;')

    async function dragDivider(name: string, x: number, y: number) {
      const divider = page.getByRole('separator', { name })
      const bounds = (await divider.boundingBox())!
      const left = bounds.x + bounds.width / 2
      const top = bounds.y + bounds.height / 2
      await page.mouse.move(left, top)
      await page.mouse.down()
      await page.mouse.move(left + x, top + y, { steps: 8 })
      await page.mouse.up()
    }
    const width = (await employees.boundingBox())!.width
    await dragDivider('Resize pane widths', 90, 0)
    expect((await employees.boundingBox())!.width).toBeGreaterThan(width + 70)

    await tab('employees').dragTo(query)
    await expect(employees.getByLabel('Tab in pane 2')).toBeVisible()
    await expect(query.getByLabel('Tab in pane 1')).toBeVisible()
    await expect(employees.getByText('Ada', { exact: true })).toBeVisible()
    await employees.getByRole('button', { name: 'Table filters' }).click()
    await expect(employees.getByLabel('Filter mode')).toBeVisible()
    await employees.getByRole('button', { name: 'Table filters' }).click()

    await page.getByRole('button', { name: 'Workspace layout' }).click()
    await page
      .getByRole('dialog', { name: 'Workspace layout' })
      .getByRole('button', { name: 'Four-pane grid' })
      .click()
    await page.locator('#studio-sidebar').getByRole('button', { name: 'departments', exact: true }).click()
    await expect(pane('departments').getByText('Engineering', { exact: true })).toBeVisible()
    const height = (await query.boundingBox())!.height
    await dragDivider('Resize pane heights', 0, 70)
    expect((await query.boundingBox())!.height).toBeGreaterThan(height + 50)
    await page.setViewportSize({ width: 900, height: 690 })
    await expect(employees.getByRole('button', { name: 'Refresh table' }).locator('.symbol')).toBeVisible()
    await expect(
      employees.getByRole('button', { name: 'Structure', exact: true }).locator('.symbol'),
    ).toBeVisible()
    await page.setViewportSize({ width: 1300, height: 820 })
    const vertical = page.getByRole('separator', { name: 'Resize pane widths' })
    await vertical.press('ArrowLeft')
    const widthShare = await vertical.getAttribute('aria-valuenow')
    const heightShare = await page
      .getByRole('separator', { name: 'Resize pane heights' })
      .getAttribute('aria-valuenow')
    expect(Number(widthShare)).not.toBe(50)
    expect(Number(heightShare)).not.toBe(50)
    await page.waitForFunction(() =>
      Object.keys(localStorage).some((key) => {
        if (!key.startsWith('keeper-workspace-v1:')) return false
        const workspace = JSON.parse(localStorage.getItem(key) || '{}')
        return workspace.layout === 'grid' && workspace.paneShares?.x !== 50 && workspace.paneShares?.y !== 50
      }),
    )

    await app.close()
    app = await launch()
    const restored = await app.firstWindow()
    await restored.setViewportSize({ width: 1300, height: 820 })
    await expect(restored.getByRole('separator', { name: 'Resize pane widths' })).toHaveAttribute(
      'aria-valuenow',
      widthShare!,
    )
    await expect(restored.getByRole('separator', { name: 'Resize pane heights' })).toHaveAttribute(
      'aria-valuenow',
      heightShare!,
    )
    await expect(
      restored.getByRole('region', { name: 'employees' }).getByText('Ada', { exact: true }),
    ).toBeVisible()
    await expect(
      restored.getByRole('region', { name: 'departments' }).getByText('Engineering', { exact: true }),
    ).toBeVisible()
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
