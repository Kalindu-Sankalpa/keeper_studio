import type { CompletionTable } from '../shared/completion'
import { emptyFilter } from '../shared/filters'
import { defineStore } from 'pinia'
import { computed, ref, toRaw, watch } from 'vue'
import { isSqlEngine, type Config, type Entity, type Mutation, type Result, type Row } from '../shared/types'
import type {
  ConnectionStatus,
  Filters,
  HistoryEntry,
  SavedQuery,
  ScriptFile,
  TransactionState,
} from '../shared/api'
import {
  layouts,
  loadWorkspace,
  splitShare,
  workspaceKey,
  type RestorableTab,
  type SplitAxis,
  type WorkspaceLayout,
  type WorkspaceSnapshot,
} from './workspace'
export type Tab =
  | {
      id: string
      title: string
      kind: 'query'
      sql: string
      savedSql: string
      queryId: string
      folder: string
      file?: ScriptFile
      results: Result[]
      result: number
      error: string
      running: boolean
      transaction: TransactionState
    }
  | {
      id: string
      title: string
      kind: 'table'
      entity: Entity
      staged: Record<string, Mutation>
      drafts: Row[]
      filters: Filters
      view: 'Data' | 'Structure'
    }
export type QueryTab = Extract<Tab, { kind: 'query' }>
function filters(): Filters {
  return {
    rules: [emptyFilter()],
    combine: 'AND',
    mode: 'visual',
    raw: '',
    size: 50,
    page: 1,
    count: false,
    sort: '',
    desc: false,
  }
}
export type ThemePreference = 'system' | 'light' | 'dark'
export const api = window.studioApi
export const useStudio = defineStore('studio', () => {
  const config = ref<Config>(),
    status = ref<ConnectionStatus>(),
    tabId = ref(''),
    tabs = ref<Tab[]>([]),
    entities = ref<Entity[]>([])
  const databases = ref<string[]>([]),
    saved = ref<SavedQuery[]>([]),
    history = ref<HistoryEntry[]>([]),
    message = ref(''),
    error = ref('')
  const themeSetting = localStorage.getItem('keeper-theme')
  const theme = ref<ThemePreference>(
    themeSetting === 'dark' || themeSetting === 'light' ? themeSetting : 'system',
  )
  const systemDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
  const effectiveTheme = computed(() =>
    theme.value === 'system' ? (systemDark.value ? 'dark' : 'light') : theme.value,
  )
  const stats = ref(''),
    side = ref('Database'),
    filter = ref('')
  const columns = ref<Record<string, Row[]>>({})
  const completionTables = ref<CompletionTable[]>([])
  const completionSchema = ref('')
  const active = computed(() => tabs.value.find((t) => t.id === tabId.value))
  const queryTabs = computed(() => tabs.value.filter((tab): tab is QueryTab => tab.kind === 'query'))
  const layout = ref<WorkspaceLayout>('single')
  const paneIds = ref<string[]>([])
  const focusedPane = ref(0)
  const paneShares = ref<Record<SplitAxis, number>>({ x: 50, y: 50 })
  const dirty = (t: Tab) => (t.kind === 'query' ? t.sql !== t.savedSql : Object.keys(t.staged).length > 0)
  function report(e: unknown) {
    error.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
  }
  function notify(text: string) {
    message.value = text
    error.value = ''
  }
  async function loadEntities() {
    const connection = config.value
    const catalog = await api.catalog()
    if (connection !== config.value) return
    entities.value = catalog.entities
    columns.value = catalog.columns
    completionTables.value = catalog.completionTables
    completionSchema.value = catalog.completionSchema
    databases.value = catalog.databases
  }
  let restoreInProgress = false
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const workspace = computed(() => ({
    tabId: tabId.value,
    layout: layout.value,
    paneIds: paneIds.value,
    focusedPane: focusedPane.value,
    paneShares: paneShares.value,
    tabs: tabs.value.map(
      (tab): RestorableTab =>
        tab.kind === 'query'
          ? {
              id: tab.id,
              title: tab.title,
              kind: tab.kind,
              sql: tab.sql,
              savedSql: tab.savedSql,
              queryId: tab.queryId,
              folder: tab.folder,
              file: tab.file,
            }
          : {
              id: tab.id,
              title: tab.title,
              kind: tab.kind,
              entity: tab.entity,
              filters: tab.filters,
              view: tab.view,
            },
    ),
  }))
  function rememberWorkspace() {
    clearTimeout(saveTimer)
    if (!config.value || !isSqlEngine(config.value.engine) || restoreInProgress) return
    try {
      localStorage.setItem(workspaceKey(config.value), JSON.stringify(workspace.value))
    } catch {
      // The workspace remains available in memory when browser storage is unavailable.
    }
  }
  watch(
    workspace,
    () => {
      clearTimeout(saveTimer)
      if (!restoreInProgress) saveTimer = setTimeout(rememberWorkspace, 200)
    },
    { deep: true, flush: 'sync' },
  )
  async function connect(c: Config) {
    const next = await api.connect(plain(c))
    rememberWorkspace()
    const restore = loadWorkspace(c)
    restoreInProgress = true
    config.value = c
    status.value = next
    entities.value = []
    columns.value = {}
    completionTables.value = []
    completionSchema.value = ''
    databases.value = []
    stats.value = ''
    filter.value = ''
    tabs.value = []
    tabId.value = ''
    if (!isSqlEngine(c.engine)) {
      restoreLayout()
      restoreInProgress = false
      return
    }
    if (restore) {
      tabs.value = restore.tabs.flatMap((entry): Tab[] => {
        if (entry.kind === 'query')
          return [
            {
              ...entry,
              folder: entry.folder || '',
              results: [],
              result: 0,
              error: '',
              running: false,
              transaction: 'idle',
            },
          ]
        if (entry.kind === 'table')
          return [
            {
              ...entry,
              filters: { ...filters(), ...entry.filters },
              view: entry.view || 'Data',
              staged: {},
              drafts: [],
            },
          ]
        return []
      })
      tabId.value = tabs.value.some((tab) => tab.id === restore.tabId)
        ? restore.tabId
        : tabs.value[0]?.id || ''
      restoreLayout(restore)
    } else restoreLayout()
    side.value = 'Database'
    try {
      await loadEntities()
      const catalog = entities.value
      if (restore) {
        tabs.value = tabs.value.filter(
          (tab) =>
            tab.kind !== 'table' ||
            catalog.some(
              (entry) =>
                entry.name === tab.entity.name &&
                entry.schema === tab.entity.schema &&
                entry.kind === tab.entity.kind,
            ),
        )
        const tabIds = new Set(tabs.value.map((tab) => tab.id))
        paneIds.value = paneIds.value.map((id) => (tabIds.has(id) ? id : ''))
        if (tabId.value && !tabIds.has(tabId.value)) {
          if (isTiled()) {
            const next = paneIds.value.findIndex(Boolean)
            focusPane(next < 0 ? focusedPane.value : next)
          } else tabId.value = tabs.value[0]?.id || ''
        }
      }
      await reloadLists()
    } catch (error) {
      report(error)
    } finally {
      restoreInProgress = false
      rememberWorkspace()
    }
  }
  async function disconnect() {
    await api.disconnect()
    rememberWorkspace()
    config.value = undefined
    status.value = undefined
    tabs.value = []
    tabId.value = ''
    restoreLayout()
    entities.value = []
    columns.value = {}
    completionTables.value = []
    completionSchema.value = ''
    databases.value = []
    stats.value = ''
  }
  async function reloadLists() {
    ;[saved.value, history.value] = await Promise.all([api.saved(), api.history()])
  }
  function isTiled() {
    return layout.value !== 'single'
  }
  function focusPane(index: number) {
    if (!isTiled() || index < 0 || index >= paneIds.value.length) return
    focusedPane.value = index
    tabId.value = paneIds.value[index]
  }
  function placeTab(index: number, id: string) {
    if (index < 0 || index >= paneIds.value.length || !tabs.value.some((tab) => tab.id === id)) return
    const current = paneIds.value.indexOf(id)
    if (current >= 0) paneIds.value[current] = paneIds.value[index]
    paneIds.value[index] = id
    focusPane(index)
  }
  function activateTab(id: string) {
    const tab = tabs.value.find((item) => item.id === id)
    if (!tab) return
    if (isTiled()) {
      const index = paneIds.value.indexOf(tab.id)
      if (index >= 0) focusPane(index)
      else {
        const empty = paneIds.value.indexOf('')
        placeTab(!paneIds.value[focusedPane.value] || empty < 0 ? focusedPane.value : empty, tab.id)
      }
    } else tabId.value = id
  }
  function setLayout(next: WorkspaceLayout) {
    if (next === 'single') {
      tabId.value ||= paneIds.value.find(Boolean) || tabs.value[0]?.id || ''
      layout.value = 'single'
      paneIds.value = []
      focusedPane.value = 0
      return
    }
    const count = layouts[next].count
    const ids = Array.from({ length: count }, (_, index) => paneIds.value[index] || '')
    const selected = active.value?.id || ''
    let index = selected ? ids.indexOf(selected) : -1
    if (index < 0) {
      index = Math.min(focusedPane.value, count - 1)
      if (selected) ids[index] = selected
    }
    const available = tabs.value.map((tab) => tab.id).filter((id) => !ids.includes(id))
    paneIds.value = ids.map((id) => id || available.shift() || '')
    layout.value = next
    focusPane(paneIds.value[index] ? index : Math.max(0, paneIds.value.findIndex(Boolean)))
  }
  function restoreLayout(snapshot?: WorkspaceSnapshot) {
    layout.value = snapshot?.layout && Object.hasOwn(layouts, snapshot.layout) ? snapshot.layout : 'single'
    paneIds.value = []
    focusedPane.value = 0
    paneShares.value = { x: splitShare(snapshot?.paneShares?.x), y: splitShare(snapshot?.paneShares?.y) }
    if (!isTiled()) return
    const remaining = new Set(tabs.value.map((tab) => tab.id))
    const saved = Array.isArray(snapshot?.paneIds) ? snapshot.paneIds : []
    paneIds.value = Array.from({ length: layouts[layout.value].count }, (_, index) =>
      remaining.delete(saved[index]) ? saved[index] : '',
    )
    const index = snapshot?.focusedPane
    focusedPane.value =
      typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < paneIds.value.length
        ? index
        : 0
    if (snapshot?.tabId === '') focusPane(focusedPane.value)
    else if (active.value) activateTab(tabId.value)
    else if (!active.value) focusPane(focusedPane.value)
  }
  function query(sql = '', title = '', queryId = '', folder = '', file?: ScriptFile) {
    const id = crypto.randomUUID()
    const titles = new Set(queryTabs.value.map((tab) => tab.title))
    let number = 1
    while (titles.has('Query ' + number)) number++
    tabs.value.push({
      id,
      title: title || 'Query ' + number,
      kind: 'query',
      sql,
      savedSql: sql,
      queryId,
      folder,
      file,
      results: [],
      result: 0,
      running: false,
      transaction: 'idle',
      error: '',
    })
    activateTab(id)
  }
  function table(entity: Entity) {
    const existing = tabs.value.find(
      (t) => t.kind === 'table' && t.entity.name === entity.name && t.entity.schema === entity.schema,
    )
    if (existing) {
      activateTab(existing.id)
      return
    }
    const id = crypto.randomUUID()
    tabs.value.push({
      id,
      kind: 'table',
      title: entity.name,
      entity,
      staged: {},
      drafts: [],
      filters: filters(),
      view: 'Data',
    })
    activateTab(id)
  }
  function close(id: string) {
    const i = tabs.value.findIndex((t) => t.id === id),
      tab = tabs.value[i]
    if (!tab || (tab.kind === 'query' && tab.running)) return
    if (tab.kind === 'query' && tab.transaction !== 'idle') {
      report(Error('Commit or roll back this tab’s transaction before closing it'))
      return
    }
    if (dirty(tab) && !confirm('Discard unsaved changes in ' + tab.title + '?')) return
    tabs.value.splice(i, 1)
    const paneIndex = paneIds.value.indexOf(id)
    if (paneIndex >= 0) paneIds.value[paneIndex] = ''
    if (tabId.value !== id) return
    if (paneIndex >= 0) {
      const next = paneIds.value.findIndex(Boolean)
      focusPane(next >= 0 ? next : paneIndex)
    } else {
      tabId.value = ''
      const next = tabs.value[i] || tabs.value[i - 1]
      if (next) activateTab(next.id)
    }
  }
  function reorder(from: string, to: string) {
    const source = tabs.value.findIndex((t) => t.id === from),
      target = tabs.value.findIndex((t) => t.id === to)
    if (source < 0 || target < 0 || source === target) return
    const item = tabs.value.splice(source, 1)[0]
    tabs.value.splice(target, 0, item)
  }
  return {
    config,
    status,
    tabId,
    tabs,
    entities,
    columns,
    completionTables,
    completionSchema,
    databases,
    saved,
    history,
    message,
    error,
    stats,
    theme,
    systemDark,
    effectiveTheme,
    side,
    filter,
    active,
    queryTabs,
    layout,
    paneIds,
    focusedPane,
    paneShares,
    activateTab,
    focusPane,
    placeTab,
    setLayout,
    dirty,
    report,
    notify,
    loadEntities,
    connect,
    disconnect,
    reloadLists,
    rememberWorkspace,
    query,
    table,
    close,
    reorder,
  }
})
export function plain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  const data = toRaw(value)
  if (ArrayBuffer.isView(data) || data instanceof Date) return data
  if (Array.isArray(data)) return data.map(plain) as T
  return Object.fromEntries(Object.entries(data).map(([key, item]) => [key, plain(item)])) as T
}
export function display(value: any) {
  if (value === null || value === undefined) return 'NULL'
  if (ArrayBuffer.isView(value))
    return (
      '0x' +
      Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('')
    )
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}
