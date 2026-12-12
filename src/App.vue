<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { api, plain, useStudio, type Tab, type ThemePreference } from './store'
import type { SchemaModel } from '../shared/model'
import type { SavedQuery } from '../shared/api'
import { defaults, isSqlEngine, type Entity } from '../shared/types'
import Connection from './components/Connection.vue'
import QueryWorkspace from './components/QueryWorkspace.vue'
import TableWorkspace from './components/TableWorkspace.vue'
import Modal from './components/Modal.vue'
import AccountManager from './components/AccountManager.vue'
import Icon from './components/Icon.vue'
import type { IconName } from './icons'
import SchemaDialog from './components/SchemaDialog.vue'
import Relationships from './components/Relationships.vue'
import ReverseEngineer from './components/ReverseEngineer.vue'
import MongoWorkspace from './components/MongoWorkspace.vue'
import RedisWorkspace from './components/RedisWorkspace.vue'
import SchemaCompare from './components/SchemaCompare.vue'
import MysqlBackup from './components/MysqlBackup.vue'
import MysqlServer from './components/MysqlServer.vue'
import DatabaseList from './components/DatabaseList.vue'
import DatabaseManager from './components/DatabaseManager.vue'
import WorkspaceDivider from './components/WorkspaceDivider.vue'
import { layouts, paneMinimum, type WorkspaceLayout } from './workspace'
import { scrollAcross } from './scrollEdges'
const studio = useStudio(),
  collapsed = ref(false),
  modal = ref(''),
  search = ref(''),
  filterInput = ref<HTMLInputElement>(),
  tabList = ref<{ $el: HTMLElement }>(),
  commandList = ref<HTMLElement>(),
  openTree = ref<Record<string, boolean>>({})
const detailsLoaded = new Set<string>()
const drag = ref(''),
  menuTab = ref<Tab>(),
  schemaModel = ref<SchemaModel>(),
  selection = ref(0),
  working = ref(false)
type DropPosition = 'fill' | 'left' | 'right' | 'top' | 'bottom'
const dropTarget = ref<{ index: number; position: DropPosition }>()
const tabMime = 'application/x-keeper-tab'
const groups = [
  ['table', 'Tables', 'table_chart'],
  ['view', 'Views', 'visibility'],
  ['routine', 'Routines', 'function'],
] as const
const destinations = [
  ['Database', 'database'],
  ['Saved queries', 'folder_open'],
  ['History', 'history'],
] as const
const entityKey = (e: Entity) => e.schema + '.' + e.name
const searchEntities = computed(() =>
  studio.entities.filter((e) => {
    const term = studio.filter.toLowerCase()
    return (
      entityKey(e).toLowerCase().includes(term) ||
      (studio.columns[entityKey(e)] || []).some((c) => String(c.name).toLowerCase().includes(term))
    )
  }),
)
const savedFilter = ref('')
const sqlConnected = computed(() => studio.config && isSqlEngine(studio.config.engine))
const serverSql = computed(() => studio.config?.engine === 'postgres' || studio.config?.engine === 'mysql')
const activeDatabase = computed(() =>
  (studio.config?.engine === 'mysql' && studio.completionSchema) || studio.config?.database || '',
)
const mysqlBackupAvailable = computed(() => studio.config?.engine === 'mysql')
const sqlQueriesAvailable = computed(() => sqlConnected.value && (studio.config?.engine !== 'postgres' || !!activeDatabase.value))
const historyFilter = ref('')
const showTiles = computed(() => studio.layout !== 'single')
const workspacePanes = computed(() =>
  showTiles.value ? studio.paneIds.map((id) => studio.tabs.find((tab) => tab.id === id)) : [studio.active],
)
function chooseLayout(layout: WorkspaceLayout) {
  studio.setLayout(layout)
  modal.value = ''
}
function selectPaneTab(index: number, event: Event) {
  studio.placeTab(index, (event.target as HTMLSelectElement).value)
}
function queryInPane(index: number) {
  studio.focusPane(index)
  studio.query()
}
function panePosition(index: number) {
  const row = studio.layout === 'grid' ? Math.floor(index / 2) : studio.layout === 'rows' ? index : 0
  const column = studio.layout === 'grid' ? index % 2 : studio.layout === 'columns' ? index : 0
  return { gridRow: 2 * row + 1, gridColumn: 2 * column + 1 }
}
function startTabDrag(event: DragEvent, id: string) {
  if (!event.dataTransfer) return
  drag.value = id
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData(tabMime, id)
}
function clearTabDrag() {
  drag.value = ''
  dropTarget.value = undefined
}
function allowTabDrop(event: DragEvent) {
  if (!drag.value || !event.dataTransfer?.types.includes(tabMime)) return false
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'move'
  return true
}
function reorderTab(event: DragEvent, id: string) {
  if (!allowTabDrop(event)) return
  if (event.dataTransfer?.getData(tabMime) === drag.value) studio.reorder(drag.value, id)
  clearTabDrag()
}
function dockPosition(event: DragEvent): DropPosition {
  if (showTiles.value || !studio.active || studio.tabId === drag.value) return 'fill'
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const x = (event.clientX - box.left) / box.width
  const y = (event.clientY - box.top) / box.height
  const nearest = Math.min(x, 1 - x, y, 1 - y)
  if (nearest > 0.26) return 'fill'
  if (nearest === x) return 'left'
  if (nearest === 1 - x) return 'right'
  return nearest === y ? 'top' : 'bottom'
}
function dragOverPane(event: DragEvent, index: number) {
  if (!allowTabDrop(event)) return
  const position = dockPosition(event)
  if (dropTarget.value?.index !== index || dropTarget.value.position !== position)
    dropTarget.value = { index, position }
}
function leavePane(event: DragEvent, index: number) {
  if (
    dropTarget.value?.index === index &&
    !(
      event.relatedTarget instanceof Node &&
      (event.currentTarget as HTMLElement).contains(event.relatedTarget)
    )
  )
    dropTarget.value = undefined
}
function dropOnPane(event: DragEvent, index: number) {
  if (!allowTabDrop(event)) return
  const id = event.dataTransfer?.getData(tabMime)
  const position = dockPosition(event)
  if (id === drag.value) {
    if (showTiles.value) studio.placeTab(index, id)
    else if (position === 'fill') studio.activateTab(id)
    else {
      const active = studio.tabId
      const destination = position === 'left' || position === 'top' ? 0 : 1
      studio.setLayout(position === 'left' || position === 'right' ? 'columns' : 'rows')
      studio.placeTab(1 - destination, active)
      studio.placeTab(destination, id)
    }
  }
  clearTabDrag()
}
const recentHistory = computed(() => {
  const term = historyFilter.value.trim().toLowerCase()
  return studio.history.filter((item) =>
    [item.sql, item.connection].some((value) => value.toLowerCase().includes(term)),
  )
})
const savedGroups = computed(() => {
  const search = savedFilter.value.trim().toLowerCase()
  const groups = new Map<string, SavedQuery[]>()
  for (const query of studio.saved) {
    if (
      search &&
      ![query.name, query.folder, query.sql].some((value) => value?.toLowerCase().includes(search))
    )
      continue
    const name = query.pinned ? '★ Pinned' : query.folder || 'Ungrouped'
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name)!.push(query)
  }
  return Array.from(groups.entries())
})
async function togglePin(query: SavedQuery) {
  try {
    await api.saveQuery({ ...query, pinned: !query.pinned })
    await studio.reloadLists()
  } catch (error) {
    studio.report(error)
  }
}
type Command = readonly [string, string, () => unknown]
const commands = computed(() =>
  (
    [
      ...(studio.config && sqlConnected.value
        ? ([
            ...(sqlQueriesAvailable.value
              ? ([
                  ['New query', 'Ctrl T', () => studio.query()],
                  ['Workspace layout', '', () => (modal.value = 'layout')],
                  ['Open SQL file', 'Ctrl O', openScript],
                ] as const)
              : []),
            ...(activeDatabase.value
              ? ([
                  ['Filter schema', 'Ctrl K', () => focusSearch()],
                  ['Refresh schema', '', () => refresh()],
                  ['Open relationship diagram', '', openLiveDiagram],
                  ['Reverse engineer database', '', () => (modal.value = 'reverse-engineer')],
                ] as const)
              : []),
            ...(serverSql.value ? [['Manage databases', '', () => (modal.value = 'databases')] as const] : []),
            ...(studio.config.engine === 'mysql'
              ? ([
                  ['Users and privileges', '', () => (modal.value = 'accounts')],
                  ['MySQL server diagnostics', '', () => (modal.value = 'mysql-server')],
                  ...(mysqlBackupAvailable.value
                    ? [['MySQL backup and restore', '', () => (modal.value = 'mysql-backup')] as const]
                    : []),
                ] as const)
              : []),
            ...(!studio.config.readOnly && activeDatabase.value
              ? [
                  ['Create table', '', () => (modal.value = 'create-table')] as const,
                  ['Create view', '', () => (modal.value = 'create-view')] as const,
                ]
              : []),
            ...(studio.config.engine === 'sqlite'
              ? ([
                  ['Back up SQLite', '', () => sqliteCopy('backup')],
                  ['Restore SQLite backup to a new file', '', () => sqliteCopy('restore')],
                ] as const)
              : []),
          ] as const)
        : []),
      ...(studio.config ? [['Disconnect', '', disconnect] as const] : []),
      ['Open schema model', '', () => openModel('model')],
      ['Compare SQL schemas', '', () => (modal.value = 'schema-compare')],
      ['Import MySQL CREATE script', '', () => openModel('sql')],
      ['Appearance and theme', '', () => (modal.value = 'theme')],
      ['Keyboard shortcuts', '?', () => (modal.value = 'shortcuts')],
      ...studio.entities
        .filter((e) => e.kind !== 'routine')
        .map((e) => ['Open ' + entityKey(e), '', () => studio.table(e)] as const),
    ] as Command[]
  )
    .filter(([label]) => String(label).toLowerCase().includes(search.value.toLowerCase()))
    .slice(0, 30),
)
const commandIcons: Partial<Record<string, IconName>> = {
  'New query': 'code',
  'Workspace layout': 'grid_view',
  'Open SQL file': 'file_open',
  'Filter schema': 'filter_alt',
  'Refresh schema': 'refresh',
  'Open relationship diagram': 'account_tree',
  'Reverse engineer database': 'account_tree',
  'Open schema model': 'folder_open',
  'Compare SQL schemas': 'view_column',
  'Import MySQL CREATE script': 'code_blocks',
  'Users and privileges': 'key',
  'MySQL backup and restore': 'download',
  'MySQL server diagnostics': 'dns',
  'Create table': 'table_chart',
  'Create view': 'visibility',
  'Back up SQLite': 'download',
  'Restore SQLite backup to a new file': 'upload',
  Disconnect: 'logout',
  'Appearance and theme': 'light_mode',
  'Keyboard shortcuts': 'help',
}
watch(selection, async () => {
  await nextTick()
  commandList.value?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
})
watch(
  () => studio.tabId,
  async () => {
    await nextTick()
    tabHost()?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  },
)
function tabHost() {
  return tabList.value?.$el as HTMLElement | undefined
}
const keyboard = [
  ['New query', 'Ctrl T'],
  ['Open SQL file', 'Ctrl O'],
  ['Run SQL or selection', 'Ctrl Enter'],
  ['Run current statement', 'Ctrl Shift Enter'],
  ['Save SQL file or query', 'Ctrl S'],
  ['Save SQL as', 'Ctrl Shift S'],
  ['Filter schema', 'Ctrl K'],
  ['Command palette', 'Ctrl P / Ctrl Shift P'],
  ['Close current tab', 'Ctrl W'],
  ['Set table cell to NULL', 'Ctrl Shift N'],
  ['Open shortcuts', '?'],
]
async function sqliteCopy(operation: 'backup' | 'restore') {
  try {
    const path = await (operation === 'backup' ? api.backupSqlite() : api.restoreSqlite())
    if (path)
      studio.notify(
        (operation === 'backup' ? 'SQLite backup saved to ' : 'SQLite backup restored to ') + path,
      )
  } catch (error) {
    studio.report(error)
  }
}
function openLiveDiagram() {
  schemaModel.value = undefined
  modal.value = 'relationships'
}
function showModel(model: SchemaModel) {
  schemaModel.value = model
  modal.value = 'relationships'
}
async function openModel(kind: 'model' | 'sql') {
  try {
    const model = await api.openModel(kind)
    if (model) showModel(model)
  } catch (error) {
    studio.report(error)
  }
}
const appearance = [
  ['system', 'System'],
  ['light', 'Light'],
  ['dark', 'Dark'],
] as const
const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
function syncSystemTheme() {
  studio.systemDark = colorScheme.matches
}
function chooseTheme(preference: ThemePreference) {
  studio.theme = preference
  modal.value = ''
}
watch(
  () => studio.config,
  () => {
    detailsLoaded.clear()
    openTree.value = {}
  },
)
watch(
  () => studio.effectiveTheme,
  (theme) => {
    document.documentElement.dataset.theme = theme
  },
  { immediate: true },
)
watch(
  () => studio.theme,
  (theme) => localStorage.setItem('keeper-theme', theme),
)
function palette() {
  search.value = ''
  selection.value = 0
  modal.value = 'palette'
}
function select(index: number) {
  const command = commands.value[index]
  if (!command) return
  modal.value = ''
  void command[2]()
}
function focusSearch() {
  collapsed.value = false
  studio.side = 'Database'
  setTimeout(() => filterInput.value?.focus(), 0)
}
function canLeave() {
  const pendingRows = studio.tabs.some((tab) => tab.kind === 'table' && studio.dirty(tab))
  const transaction = studio.tabs.some((tab) => tab.kind === 'query' && tab.transaction !== 'idle')
  return (
    !(pendingRows || transaction) ||
    confirm('Leave this workspace and discard pending rows or open transactions?')
  )
}
async function disconnect() {
  if (!canLeave()) return
  try {
    await studio.disconnect()
  } catch (e) {
    studio.report(e)
  }
}
async function reconnect(changes: { database?: string; readOnly?: boolean }) {
  if (!studio.config || working.value || !canLeave()) return false
  working.value = true
  studio.error = ''
  try {
    await studio.connect({ ...plain(studio.config), ...changes })
    return true
  } catch (e) {
    studio.report(e)
    return false
  } finally {
    working.value = false
  }
}
function chooseDatabase(database: string) {
  if (database === activeDatabase.value && database === studio.config?.database) return
  void reconnect({ database })
}
function releaseDatabase(database: string) {
  return database === activeDatabase.value || database === studio.config?.database
    ? reconnect({ database: '' })
    : Promise.resolve(true)
}
async function refresh() {
  try {
    await studio.loadEntities()
  } catch (e) {
    studio.report(e)
  }
}
async function expand(e: Entity) {
  const key = entityKey(e)
  const connection = studio.config
  openTree.value[key] = !openTree.value[key]
  if (!openTree.value[key] || detailsLoaded.has(key)) return
  try {
    const structure = await api.structure(plain(e))
    if (connection !== studio.config) return
    studio.columns[key] = structure.columns
    detailsLoaded.add(key)
  } catch (error) {
    studio.report(error)
  }
}
async function openFile(path: string) {
  if (!canLeave()) return
  try {
    await studio.connect({ ...defaults(), database: path, name: path.split('/').pop() || path })
  } catch (e) {
    studio.report(e)
  }
}
async function openScript() {
  const connection = studio.config
  try {
    const opened = await api.openScript()
    if (!opened || studio.config !== connection) return
    const tab = studio.tabs.find((entry) => entry.kind === 'query' && entry.file?.id === opened.file.id)
    if (tab) studio.activateTab(tab.id)
    else studio.query(opened.sql, opened.file.name, '', '', opened.file)
  } catch (error) {
    studio.report(error)
  }
}
async function removeQuery(id: string, name: string) {
  try {
    if (confirm('Delete ' + name + '?')) {
      await api.removeQuery(id)
      await studio.reloadLists()
    }
  } catch (e) {
    studio.report(e)
  }
}
function duplicate() {
  const tab = menuTab.value
  if (tab?.kind === 'query') studio.query(tab.sql, tab.title + ' copy')
  modal.value = ''
}
let off: (() => void) | undefined
function shortcuts(e: KeyboardEvent) {
  if (document.querySelector('dialog[open]') || e.defaultPrevented) return
  const key = e.key.toLowerCase(),
    inInput = e.target instanceof HTMLElement && !!e.target.closest('input,textarea,select,[contenteditable]')
  if (e.ctrlKey && key === 'p') {
    e.preventDefault()
    palette()
  } else if (!modal.value && sqlQueriesAvailable.value && e.ctrlKey && key === 'o') {
    e.preventDefault()
    void openScript()
  } else if (!modal.value && sqlConnected.value && activeDatabase.value && e.ctrlKey && key === 'k') {
    e.preventDefault()
    focusSearch()
  } else if (!modal.value && sqlQueriesAvailable.value && e.ctrlKey && key === 't') {
    e.preventDefault()
    studio.query()
  } else if (!modal.value && e.ctrlKey && key === 'w' && studio.active) {
    e.preventDefault()
    studio.close(studio.active.id)
  } else if (!inInput && !modal.value && key === '?') {
    e.preventDefault()
    modal.value = 'shortcuts'
  }
}
onMounted(() => {
  colorScheme.addEventListener('change', syncSystemTheme)
  syncSystemTheme()
  window.addEventListener('pagehide', studio.rememberWorkspace)
  off = api.onOpenFile(openFile)
  api.ready()
  window.addEventListener('keydown', shortcuts)
})
onUnmounted(() => {
  colorScheme.removeEventListener('change', syncSystemTheme)
  window.removeEventListener('pagehide', studio.rememberWorkspace)
  off?.()
  window.removeEventListener('keydown', shortcuts)
})

function showTabMenu(tab: Tab) {
  menuTab.value = tab
  modal.value = 'tab'
}
function showInSplit() {
  const tab = menuTab.value
  if (!tab) return
  if (studio.layout === 'single') studio.setLayout('columns')
  const existing = studio.paneIds.indexOf(tab.id)
  if (existing >= 0) studio.focusPane(existing)
  else {
    const empty = studio.paneIds.indexOf('')
    studio.placeTab(empty >= 0 ? empty : (studio.focusedPane + 1) % studio.paneIds.length, tab.id)
  }
  modal.value = ''
}
function dismissNotification() {
  studio.error = ''
  studio.message = ''
}
function closeMenuTab() {
  if (menuTab.value) studio.close(menuTab.value.id)
  modal.value = ''
}
</script>
<template>
  <div class="shell">
    <header class="titlebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"
          ><span class="logo"><i></i><i></i><i></i></span
        ></span>
        <span>Keeper <strong>Studio</strong></span>
      </div>
      <template v-if="studio.config">
        <button
          class="icon sidebar-toggle"
          aria-label="Toggle sidebar"
          title="Toggle sidebar"
          :aria-expanded="!collapsed"
          aria-controls="studio-sidebar"
          @click="collapsed = !collapsed"
        >
          <Icon :name="collapsed ? 'left_panel_open' : 'left_panel_close'" />
        </button>
        <span class="connection-pill" :title="studio.config.name">
          <i class="dot" :style="{ background: studio.config.color }"></i
          ><span>{{ studio.config.name }}</span>
        </span>
      </template>
      <span class="spacer"></span>
      <button class="command-trigger" @click="palette">
        <Icon name="search" /><span>Commands</span><kbd>Ctrl P</kbd>
      </button>
      <span class="spacer header-space"></span>
      <button
        v-if="studio.config"
        class="mode-chip"
        :disabled="working"
        :class="{ selected: studio.config.readOnly }"
        :aria-pressed="studio.config.readOnly"
        @click="reconnect({ readOnly: !studio.config.readOnly })"
      >
        <Icon :name="studio.config.readOnly ? 'lock' : 'lock_open'" />{{
          studio.config.readOnly ? 'Read only' : 'Read / write'
        }}
      </button>
      <button
        class="icon theme-toggle"
        aria-label="Appearance and theme"
        title="Appearance and theme"
        @click="modal = 'theme'"
      >
        <Icon :name="studio.effectiveTheme === 'dark' ? 'light_mode' : 'dark_mode'" />
      </button>
      <button v-if="studio.config" class="disconnect" @click="disconnect">
        <Icon name="logout" />Disconnect
      </button>
    </header>

    <Connection v-if="!studio.config" />
    <MongoWorkspace v-else-if="studio.config.engine === 'mongodb'" :collapsed="collapsed" />
    <RedisWorkspace
      v-else-if="studio.config.engine === 'redis'"
      :key="studio.config.database"
      :collapsed="collapsed"
      :switching="working"
      @select="chooseDatabase"
    />
    <div v-else class="workspace" :class="{ collapsed }">
      <aside id="studio-sidebar" class="sidebar" :inert="collapsed" :aria-hidden="collapsed || undefined">
        <DatabaseList
          v-if="studio.side === 'Database' && serverSql"
          :databases="studio.databases"
          :active="activeDatabase"
          :busy="working"
          manageable
          server-view
          @select="chooseDatabase"
          @refresh="refresh"
          @manage="modal = 'databases'"
        />
        <div class="panel-title" v-if="studio.side !== 'Database' || activeDatabase">
          <span>{{ studio.side === 'Database' && serverSql ? 'Schema' : studio.side }}</span>
          <div class="panel-actions" v-if="studio.side === 'Database' && activeDatabase">
            <button
              v-if="!studio.config.readOnly"
              class="icon create-table"
              title="Create table"
              aria-label="Create table"
              @click="modal = 'create-table'"
            >
              <Icon name="add" />
            </button>
            <button class="icon" title="Refresh schema" aria-label="Refresh schema" @click="refresh">
              <Icon name="refresh" />
            </button>
          </div>
        </div>
        <template v-if="studio.side === 'Database'">
          <div v-if="!serverSql" class="database-picker">
            <Icon name="database" />
            <span class="database-file" :title="studio.config.database">{{
              studio.config.database.split('/').pop()
            }}</span>
          </div>
          <div v-if="activeDatabase" class="schema-search">
            <Icon name="search" />
            <input
              class="schema-filter"
              ref="filterInput"
              v-model="studio.filter"
              aria-label="Filter schema"
              placeholder="Filter schema…"
            />
            <kbd>Ctrl K</kbd>
          </div>
          <button
            v-if="studio.config.engine === 'mysql'"
            class="plain sidebar-tool"
            @click="modal = 'accounts'"
          >
            <Icon name="key" />Users and privileges
          </button>
          <button v-if="activeDatabase" class="plain sidebar-tool" @click="modal = 'reverse-engineer'">
            <Icon name="account_tree" />Reverse engineer
          </button>
          <button v-if="mysqlBackupAvailable" class="plain sidebar-tool" @click="modal = 'mysql-backup'">
            <Icon name="download" />Backup and restore
          </button>
          <button
            v-if="studio.config.engine === 'mysql'"
            class="plain sidebar-tool"
            @click="modal = 'mysql-server'"
          >
            <Icon name="dns" />Server diagnostics
          </button>
          <div v-if="activeDatabase" class="side-content" v-scroll-edges>
            <template v-for="[kind, title, icon] in groups" :key="kind">
              <details open>
                <summary class="tree-heading">
                  <Icon name="chevron_right" />
                  <span>{{ title }}</span
                  ><small>{{ searchEntities.filter((e) => e.kind === kind).length }}</small>
                </summary>
                <div v-for="entity in searchEntities.filter((e) => e.kind === kind)" :key="entityKey(entity)">
                  <div
                    class="entity tree-entity"
                    :class="{
                      chosen:
                        studio.active?.kind === 'table' &&
                        entityKey(studio.active.entity) === entityKey(entity),
                    }"
                  >
                    <button
                      v-if="kind !== 'routine'"
                      class="icon tree-expand"
                      :class="{ expanded: openTree[entityKey(entity)] }"
                      :aria-label="'Columns of ' + entity.name"
                      :aria-expanded="!!openTree[entityKey(entity)]"
                      @click="expand(entity)"
                    >
                      <Icon name="chevron_right" />
                    </button>
                    <button
                      class="entity-name"
                      :title="entityKey(entity)"
                      @click="
                        kind === 'routine'
                          ? studio.query('-- ' + entityKey(entity) + '\n')
                          : studio.table(entity)
                      "
                    >
                      <Icon :name="icon" /><span class="entity-title">{{ entity.name }}</span>
                    </button>
                  </div>
                  <div
                    v-if="kind !== 'routine' && (openTree[entityKey(entity)] || studio.filter)"
                    class="columns"
                  >
                    <div v-for="column in studio.columns[entityKey(entity)]" :key="column.name">
                      <span>{{ column.name }}</span
                      ><b v-if="column.pk">PK</b><b v-if="column.fk">FK</b><small>{{ column.type }}</small>
                    </div>
                  </div>
                </div>
              </details>
            </template>
          </div>
          <div v-else class="spacer"></div>
        </template>
        <div v-else-if="studio.side === 'Saved queries'" class="side-content side-list" v-scroll-edges>
          <input
            v-model="savedFilter"
            class="saved-search"
            aria-label="Search saved queries"
            placeholder="Search queries…"
          />
          <p v-if="!savedGroups.length" class="muted">No matching saved queries.</p>
          <details v-for="[folder, queries] in savedGroups" :key="folder" open>
            <summary>{{ folder }}</summary>
            <div v-for="q in queries" :key="q.id" class="entity">
              <button class="entity-name" :disabled="!sqlQueriesAvailable" @click="studio.query(q.sql, q.name, q.id, q.folder)">
                <Icon name="code" />{{ q.name }}
              </button>
              <button
                class="icon"
                :aria-label="(q.pinned ? 'Unpin ' : 'Pin ') + q.name"
                @click="togglePin(q)"
              >
                <Icon name="star" :class="{ 'is-pinned': q.pinned }" />
              </button>
              <button class="icon" :aria-label="'Delete ' + q.name" @click="removeQuery(q.id, q.name)">
                <Icon name="close" />
              </button>
            </div>
          </details>
        </div>
        <div v-else class="side-content side-list" v-scroll-edges>
          <label class="schema-search">
            <Icon name="search" /><input
              v-model="historyFilter"
              type="search"
              aria-label="Search recent query history"
              placeholder="Search recent history…"
            />
          </label>
          <p v-if="!studio.history.length" class="muted">No queries have run.</p>
          <p v-else-if="!recentHistory.length" class="muted">No matching queries.</p>
          <button
            v-for="h in recentHistory"
            :key="h.id"
            class="history"
            :disabled="!sqlQueriesAvailable"
            :title="h.sql"
            @click="studio.query(h.sql)"
          >
            <span>{{ h.sql }}</span
            ><small>{{ h.connection }} · {{ new Date(h.time).toLocaleString() }}</small>
          </button>
        </div>
        <nav class="side-rail" aria-label="Workspace navigation">
          <button
            v-for="[item, symbol] in destinations"
            :key="item"
            :class="{ selected: studio.side === item }"
            :aria-current="studio.side === item ? 'page' : undefined"
            @click="studio.side = item"
          >
            <span class="destination-icon"><Icon :name="symbol" /></span><span>{{ item }}</span>
          </button>
        </nav>
      </aside>
      <main class="tabs-workspace">
        <div v-if="sqlQueriesAvailable" class="workspace-tab-row">
          <TransitionGroup
            tag="nav"
            name="tabs"
            ref="tabList"
            class="tabbar"
            aria-label="Workspace tabs"
            v-scroll-edges="'x'"
            @wheel="scrollAcross"
          >
            <div
              v-for="tab in studio.tabs"
              :key="tab.id"
              class="tab"
              :class="{
                active: studio.tabId === tab.id,
                tiled: showTiles && studio.paneIds.includes(tab.id),
              }"
              draggable="true"
              @dragstart="startTabDrag($event, tab.id)"
              @dragend="clearTabDrag"
              @dragover="allowTabDrop"
              @drop="reorderTab($event, tab.id)"
              @contextmenu.prevent="showTabMenu(tab)"
            >
              <button
                class="tab-label"
                :aria-current="studio.tabId === tab.id ? 'page' : undefined"
                @click="studio.activateTab(tab.id)"
              >
                <Icon :name="tab.kind === 'query' ? 'code' : 'table_chart'" />
                <span class="tab-title">{{ tab.title }}</span
                ><i
                  class="dot"
                  :class="{ 'is-dirty': studio.dirty(tab) }"
                  :aria-hidden="!studio.dirty(tab)"
                  aria-label="Unsaved changes"
                ></i>
              </button>
              <button class="icon tab-close" :aria-label="'Close ' + tab.title" @click="studio.close(tab.id)">
                <Icon name="close" />
              </button>
            </div>
            <button
              key="new-query"
              class="icon new-tab"
              aria-label="New query"
              title="New query (Ctrl T)"
              @click="studio.query()"
            >
              <Icon name="add" />
            </button>
          </TransitionGroup>
          <button
            class="layout-trigger"
            aria-label="Workspace layout"
            aria-haspopup="dialog"
            :class="{ tonal: showTiles }"
            :title="layouts[studio.layout].label"
            @click="modal = 'layout'"
          >
            <Icon name="grid_view" /><span>Layout</span><Icon name="expand_more" />
          </button>
        </div>
        <div
          class="workspace-panes"
          :data-layout="studio.layout"
          :style="{
            '--column-share': studio.paneShares.x + 'fr',
            '--other-column-share': 100 - studio.paneShares.x + 'fr',
            '--row-share': studio.paneShares.y + 'fr',
            '--other-row-share': 100 - studio.paneShares.y + 'fr',
            '--pane-min-width': paneMinimum.x + 'px',
            '--pane-min-height': paneMinimum.y + 'px',
          }"
        >
          <section
            v-for="(tab, index) in workspacePanes"
            :key="tab?.id || 'empty-' + index"
            class="workspace-pane"
            :style="panePosition(index)"
            :data-drop="dropTarget?.index === index ? dropTarget.position : undefined"
            :class="{ 'is-focused': showTiles && studio.focusedPane === index }"
            :aria-label="showTiles ? tab?.title || 'Empty pane ' + (index + 1) : undefined"
            @focusin="showTiles && studio.focusPane(index)"
            @pointerdown="showTiles && studio.focusPane(index)"
            @dragover.capture="dragOverPane($event, index)"
            @dragleave="leavePane($event, index)"
            @drop.capture="dropOnPane($event, index)"
          >
            <header v-if="showTiles" class="pane-heading">
              <Icon :name="tab?.kind === 'table' ? 'table_chart' : 'code'" />
              <select
                :aria-label="'Tab in pane ' + (index + 1)"
                :value="tab?.id || ''"
                @change="selectPaneTab(index, $event)"
              >
                <option value="" disabled>Choose a tab</option>
                <option v-for="entry in studio.tabs" :key="entry.id" :value="entry.id">
                  {{ entry.title }}
                </option>
              </select>
            </header>
            <QueryWorkspace v-if="tab?.kind === 'query'" :tab="tab" :tiled="showTiles" />
            <TableWorkspace v-else-if="tab?.kind === 'table'" :tab="tab" :tiled="showTiles" />
            <div v-else-if="showTiles" class="empty">
              <button @click="queryInPane(index)"><Icon name="add" />New query in pane</button>
            </div>
            <div v-else class="welcome">
              <div class="welcome-mark"><Icon :name="activeDatabase ? 'terminal' : 'dns'" /></div>
              <h1>{{ activeDatabase ? (serverSql ? activeDatabase : activeDatabase.split('/').pop()) : studio.config.name }}</h1>
              <p>{{ activeDatabase ? 'Open a table from the sidebar or start a SQL query.' : 'Choose a database from the sidebar to start working.' }}</p>
              <button v-if="!activeDatabase" class="primary" @click="modal = 'databases'">
                <Icon name="tune" />Manage databases
              </button>
              <button v-else class="primary" @click="studio.query()">
                <Icon name="add" />New query <kbd>Ctrl T</kbd>
              </button>
            </div>
          </section>
          <WorkspaceDivider
            v-if="studio.layout === 'columns' || studio.layout === 'grid'"
            v-model="studio.paneShares.x"
            axis="x"
          />
          <WorkspaceDivider
            v-if="studio.layout === 'rows' || studio.layout === 'grid'"
            v-model="studio.paneShares.y"
            axis="y"
          />
        </div>
      </main>
    </div>
    <Transition name="notification">
      <div
        v-if="studio.error || studio.message"
        class="toast"
        :class="{ error: studio.error }"
        :role="studio.error ? 'alert' : 'status'"
      >
        <Icon :name="studio.error ? 'error' : 'check_circle'" /><span>{{
          studio.error || studio.message
        }}</span>
        <button class="icon" aria-label="Dismiss notification" @click="dismissNotification">
          <Icon name="close" />
        </button>
      </div>
    </Transition>
    <footer class="statusbar">
      <span class="status-connection" :class="{ online: studio.config }"
        ><i class="dot" :class="{ online: studio.config }"></i>
        {{ studio.config ? 'Connected' : 'Disconnected' }}
      </span>
      <template v-if="studio.config">
        <span class="status-engine">{{ studio.config.engine.toUpperCase() }}</span>
        <span v-if="activeDatabase" class="status-database" :title="activeDatabase"
          ><Icon name="database" />{{ activeDatabase }}</span
        >
      </template>
      <span class="spacer"></span>
      <span v-if="studio.stats" class="status-time"><Icon name="bolt" />{{ studio.stats }}</span>
      <button
        class="icon"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts"
        @click="modal = 'shortcuts'"
      >
        <Icon name="help" />
      </button>
    </footer>
    <Modal v-if="modal === 'theme'" title="Appearance" @close="modal = ''">
      <div class="dialog-body theme-options">
        <button
          v-for="[value, title] in appearance"
          :key="value"
          class="plain"
          :class="{ selected: studio.theme === value }"
          :aria-pressed="studio.theme === value"
          @click="chooseTheme(value)"
        >
          <Icon :name="value === 'system' ? 'tune' : value === 'light' ? 'light_mode' : 'dark_mode'" />
          <span>{{ title }}</span
          ><Icon v-if="studio.theme === value" name="check" />
        </button>
      </div>
    </Modal>
    <AccountManager v-if="modal === 'accounts'" @close="modal = ''" />
    <DatabaseManager
      v-if="modal === 'databases'"
      :databases="studio.databases"
      :active="activeDatabase"
      :refresh="studio.loadEntities"
      :release="releaseDatabase"
      @close="modal = ''"
    />
    <MysqlBackup v-if="modal === 'mysql-backup'" @close="modal = ''" />
    <MysqlServer v-if="modal === 'mysql-server'" @close="modal = ''" />
    <SchemaCompare v-if="modal === 'schema-compare'" :connected="!!sqlConnected && !!activeDatabase" @close="modal = ''" />
    <ReverseEngineer v-if="modal === 'reverse-engineer'" @close="modal = ''" @model="showModel" />
    <Relationships v-if="modal === 'relationships'" :model="schemaModel" @close="modal = ''" />
    <SchemaDialog
      v-if="modal === 'create-table' || modal === 'create-view'"
      :action="modal === 'create-view' ? 'Create view' : 'Create table'"
      @close="modal = ''"
    />
    <Modal v-if="modal === 'palette'" title="Commands" @close="modal = ''"
      ><div class="dialog-body">
        <input
          v-model="search"
          autofocus
          aria-label="Search commands"
          placeholder="Search commands or tables…"
          @input="selection = 0"
          @keydown.enter.prevent="select(selection)"
          @keydown.down.prevent="selection = Math.min(selection + 1, commands.length - 1)"
          @keydown.up.prevent="selection = Math.max(selection - 1, 0)"
        />
        <div ref="commandList" class="command-list" v-scroll-edges>
          <button
            v-for="([label, key], index) in commands"
            :key="label"
            :class="{ selected: index === selection }"
            @click="select(index)"
          >
            <Icon :name="commandIcons[label] || 'table_chart'" />
            <span>{{ label }}</span
            ><kbd v-if="key">{{ key }}</kbd>
          </button>
        </div>
      </div></Modal
    >
    <Modal v-if="modal === 'shortcuts'" title="Keyboard shortcuts" @close="modal = ''"
      ><div class="dialog-body">
        <div v-for="[label, key] in keyboard" :key="label" class="shortcut">
          {{ label }} <kbd>{{ key }}</kbd>
        </div>
      </div></Modal
    >
    <Modal v-if="modal === 'layout'" title="Workspace layout" @close="modal = ''">
      <div class="dialog-body layout-options">
        <button
          v-for="(layout, name) in layouts"
          :key="name"
          class="layout-option"
          :class="{ selected: studio.layout === name }"
          :aria-pressed="studio.layout === name"
          @click="chooseLayout(name)"
        >
          <span class="layout-preview" :data-layout="name" aria-hidden="true">
            <i v-for="pane in layout.count" :key="pane"></i>
          </span>
          {{ layout.label }}
        </button>
      </div>
    </Modal>
    <Modal v-if="modal === 'tab' && menuTab" :title="menuTab.title" @close="modal = ''"
      ><div class="dialog-body">
        <button @click="showInSplit">Show in split</button>
        <button v-if="menuTab.kind === 'query'" @click="duplicate">Duplicate query</button
        ><button
          @click="
            () => {
              for (const tab of [...studio.tabs]) if (tab.id !== menuTab?.id) studio.close(tab.id)
              modal = ''
            }
          "
        >
          Close other tabs</button
        ><button @click="closeMenuTab">Close tab</button>
      </div></Modal
    >
  </div>
</template>
