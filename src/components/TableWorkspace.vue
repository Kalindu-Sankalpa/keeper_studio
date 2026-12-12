<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { api, display, plain, useStudio, type Tab } from '../store'
import { emptyFilter, filterOperators, withoutValue } from '../../shared/filters'
import type { Structure } from '../../shared/api'
import { sqlEngine, type Query, type Row, type Result } from '../../shared/types'
import Grid from './Grid.vue'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import Transfer from './Transfer.vue'
import SchemaDialog from './SchemaDialog.vue'
import { tableName } from '../../shared/sql'
import { scrollAcross } from '../scrollEdges'
const props = defineProps<{ tab: Extract<Tab, { kind: 'table' }>; tiled?: boolean }>()
const studio = useStudio(),
  selected = ref<string[]>([]),
  view = computed({
    get: () => props.tab.view,
    set: (value) => {
      props.tab.view = value
    },
  }),
  modal = ref(''),
  busy = ref(false)
const filtersOpen = ref(false)
const loadError = ref('')
let disposed = false
const structure = ref<Structure>(),
  data = ref<Result & { total: number | null; hasNext: boolean }>(),
  preview = ref<Query[]>([]),
  inspect = ref<Row>()
const cols = computed(() => structure.value?.columns.map((c) => c.name) || [])
const pk = computed(() => structure.value?.columns.filter((c) => c.pk).map((c) => c.name) || [])
const types = computed(() => Object.fromEntries(structure.value?.columns.map((c) => [c.name, c.type]) || []))
const writable = computed(() => !studio.config?.readOnly && props.tab.entity.kind === 'table')
const insertable = computed(() => structure.value?.columns.filter((c) => !c.hidden).map((c) => c.name) || [])
const edits = computed(() =>
  writable.value && !busy.value && (pk.value.length || props.tab.drafts.length) ? insertable.value : [],
)
const schemaAction = ref('')
const schemaObject = ref('')
function openSchema(action: string, objectName = '') {
  if (changes.value.length) {
    studio.report(Error('Apply or discard staged row changes before changing the table structure'))
    return
  }
  schemaAction.value = action
  schemaObject.value = objectName
}
function changedSchema() {
  if (schemaAction.value === 'Drop object' || schemaAction.value === 'Rename table') {
    studio.close(props.tab.id)
  } else {
    void init()
  }
}
function triggerTemplate() {
  const engine = sqlEngine(studio.config?.engine)
  const target = tableName(engine, props.tab.entity)
  const sql =
    engine === 'postgres'
      ? 'CREATE TRIGGER trigger_name AFTER INSERT ON ' +
        target +
        '\nFOR EACH ROW EXECUTE FUNCTION trigger_function();'
      : 'CREATE TRIGGER trigger_name AFTER INSERT ON ' +
        target +
        '\nFOR EACH ROW\nBEGIN\n  -- Add trigger statements here\nEND;'
  studio.query(
    engine === 'mysql' ? 'DELIMITER $$\n' + sql.slice(0, -1) + '$$\nDELIMITER ;' : sql,
    'Create trigger',
  )
}
const canModify = computed(() => !studio.config?.readOnly)
const changes = computed(() => Object.values(props.tab.staged))
const dirty = computed(() =>
  Object.fromEntries(Object.entries(props.tab.staged).map(([key, change]) => [key, { ...change.changes }])),
)
const rows = computed(() => {
  const result = (data.value?.rows || []).flatMap((base, index) => {
    const key = pk.value.length ? 'row:' + JSON.stringify(pk.value.map((k) => base[k])) : 'view:' + index
    const stage = props.tab.staged[key]
    return stage?.type === 'delete' ? [] : [{ row: { ...base, ...stage?.changes }, key }]
  })
  return [
    ...props.tab.drafts.map((d) => ({ row: props.tab.staged[d.key]?.changes || {}, key: d.key })),
    ...result,
  ]
})
const rowData = computed(() => rows.value.map(({ row }) => row))
const rowKeys = computed(() => rows.value.map(({ key }) => key))
function original(key: string) {
  return data.value?.rows.find((r) => 'row:' + JSON.stringify(pk.value.map((k) => r[k])) === key)
}
function keys(row: Row) {
  return Object.fromEntries(pk.value.map((name) => [name, row[name]]))
}
function edit(key: string, column: string, value: any) {
  if (!writable.value || busy.value) return
  const stage = props.tab.staged[key],
    source = original(key)
  if (stage?.type === 'insert') {
    stage.changes[column] = value
    return
  }
  if (!source || !pk.value.length) return
  const snapshot = stage?.original || source
  const changes = { ...stage?.changes }
  if (Object.is(value, snapshot[column])) delete changes[column]
  else changes[column] = value
  if (Object.keys(changes).length)
    props.tab.staged[key] = { type: 'update', keys: keys(source), original: snapshot, changes }
  else delete props.tab.staged[key]
}
function add() {
  if (busy.value) return
  const key = 'draft:' + crypto.randomUUID()
  props.tab.drafts.push({ key })
  props.tab.staged[key] = { type: 'insert', keys: {}, changes: {} }
}
function remove() {
  if (busy.value) return
  for (const key of selected.value) {
    if (key.startsWith('draft:')) {
      props.tab.drafts = props.tab.drafts.filter((d) => d.key !== key)
      delete props.tab.staged[key]
      continue
    }
    const originalRow = original(key)
    if (originalRow && pk.value.length)
      props.tab.staged[key] = {
        type: 'delete',
        keys: keys(originalRow),
        original: props.tab.staged[key]?.original || originalRow,
        changes: {},
      }
  }
  selected.value = []
}
function discard() {
  props.tab.staged = {}
  props.tab.drafts = []
  selected.value = []
}
async function load(reset = false, refreshStructure = false) {
  if (busy.value) return
  if (reset) props.tab.filters.page = 1
  busy.value = true
  loadError.value = ''
  const connection = studio.config
  try {
    if (refreshStructure || !structure.value) {
      const details = await api.structure(plain(props.tab.entity))
      if (disposed || studio.config !== connection) return
      structure.value = details
      studio.columns[props.tab.entity.schema + '.' + props.tab.entity.name] = details.columns
    }
    data.value = await api.page(plain(props.tab.entity), plain(props.tab.filters))
    if (disposed || studio.config !== connection) return
    studio.stats = data.value.ms + ' ms'
    selected.value = []
  } catch (error) {
    if (!disposed && studio.config === connection)
      loadError.value = (error as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
  } finally {
    busy.value = false
  }
}
function init() {
  return load(false, true)
}
async function stage(previewOnly: boolean) {
  if (busy.value) return
  busy.value = true
  try {
    const queries = await api.apply(plain(props.tab.entity), plain(changes.value), previewOnly)
    if (previewOnly) {
      preview.value = queries
      modal.value = 'preview'
    } else {
      discard()
      modal.value = ''
      studio.notify(queries.length + ' changes applied')
    }
  } catch (e) {
    studio.report(e)
    return
  } finally {
    busy.value = false
  }
  if (!previewOnly) await load()
}
function sort(field: string) {
  if (busy.value) return
  props.tab.filters.desc = props.tab.filters.sort === field && !props.tab.filters.desc
  props.tab.filters.sort = field
  void load(true)
}
function page(delta: number) {
  props.tab.filters.page += delta
  void load()
}
function copyRow() {
  void navigator.clipboard.writeText(JSON.stringify(inspect.value, null, 2))
}
onMounted(init)
onBeforeUnmount(() => {
  disposed = true
})

function clearFilters() {
  props.tab.filters.rules = [emptyFilter()]
  props.tab.filters.raw = ''
  void load(true)
}
</script>
<template>
  <section class="table-workspace" :class="{ 'table-tiled': tiled }">
    <header class="toolbar table-heading" @wheel="tiled && scrollAcross($event)">
      <span class="object-mark"
        ><Icon :name="tab.entity.kind === 'view' ? 'visibility' : 'table_chart'"
      /></span>
      <div class="table-title">
        <span>{{ tab.entity.schema }}</span>
        <h1 :title="tab.entity.name">{{ tab.entity.name }}</h1>
      </div>
      <span class="spacer"></span>
      <div class="segmented" role="group" aria-label="Table view">
        <button
          :class="{ selected: view === 'Data' }"
          :aria-pressed="view === 'Data'"
          aria-label="Data"
          title="Data"
          @click="view = 'Data'"
        >
          <Icon name="table_view" /><span class="table-view-text">Data</span>
        </button>
        <button
          :class="{ selected: view === 'Structure' }"
          :aria-pressed="view === 'Structure'"
          aria-label="Structure"
          title="Structure"
          @click="view = 'Structure'"
        >
          <Icon name="view_column" /><span class="table-view-text">Structure</span>
        </button>
      </div>
      <div class="table-actions">
        <button
          v-if="tiled && view === 'Data'"
          aria-label="Table filters"
          title="Table filters"
          :aria-expanded="filtersOpen"
          :class="{ selected: filtersOpen }"
          @click="filtersOpen = !filtersOpen"
        >
          <Icon name="filter_alt" />
        </button>
        <button aria-label="Refresh table" title="Refresh table" :disabled="busy" @click="init">
          <Icon name="refresh" />
        </button>
        <button
          v-if="writable"
          class="plain"
          aria-label="Import"
          title="Import"
          :disabled="busy"
          @click="modal = 'import'"
        >
          <Icon name="upload" /><span class="table-action-text">Import</span>
        </button>
        <button aria-label="Export table" title="Export table" :disabled="busy" @click="modal = 'export'">
          <Icon name="download" /><span class="table-action-text">Export table</span>
        </button>
        <button
          v-if="writable && view === 'Data'"
          class="primary"
          aria-label="Add row"
          title="Add row"
          :disabled="busy"
          @click="add"
        >
          <Icon name="add" /><span class="table-action-text">Add row</span>
        </button>
      </div>
    </header>
    <div v-if="loadError" class="toolbar table-load-error" role="alert">
      <span>{{ loadError }}</span>
      <button :disabled="busy" @click="init">Retry</button>
    </div>
    <template v-if="view === 'Data'">
      <form
        v-show="!tiled || filtersOpen"
        class="toolbar filters"
        @wheel="tiled && scrollAcross($event)"
        @submit.prevent="load(true)"
      >
        <div class="filter-mode">
          <Icon name="filter_alt" />
          <select aria-label="Filter mode" v-model="tab.filters.mode">
            <option value="visual">Visual filter</option>
            <option value="raw">SQL WHERE</option>
          </select>
        </div>
        <input
          class="filter-expression"
          v-if="tab.filters.mode === 'raw'"
          v-model="tab.filters.raw"
          aria-label="WHERE expression"
          placeholder="WHERE expression"
        />
        <div v-else class="filter-fields">
          <select
            v-if="tab.filters.rules.length > 1"
            v-model="tab.filters.combine"
            aria-label="Match filters"
          >
            <option value="AND">Match all</option>
            <option value="OR">Match any</option>
          </select>
          <div v-for="(rule, index) in tab.filters.rules" :key="index" class="filter-rule">
            <select v-model="rule.field" :aria-label="'Filter column ' + (index + 1)">
              <option value="">Any column</option>
              <option v-for="col in cols" :key="col">{{ col }}</option>
            </select>
            <select class="filter-operator" v-model="rule.op" :aria-label="'Filter operator ' + (index + 1)">
              <option v-for="op in filterOperators" :key="op">{{ op }}</option>
            </select>
            <input
              v-if="!withoutValue(rule.op)"
              v-model="rule.value"
              :aria-label="'Filter value ' + (index + 1)"
              placeholder="Filter value"
            />
            <button
              v-if="tab.filters.rules.length > 1"
              class="icon"
              type="button"
              :aria-label="'Remove filter ' + (index + 1)"
              @click="tab.filters.rules.splice(index, 1)"
            >
              <Icon name="close" />
            </button>
          </div>
        </div>
        <div class="filter-actions">
          <button
            v-if="tab.filters.mode === 'visual'"
            class="plain"
            type="button"
            @click="tab.filters.rules.push(emptyFilter())"
          >
            <Icon name="add" />Filter rule
          </button>
          <button class="tonal" :disabled="busy">Filter</button>
          <button type="button" class="plain" :disabled="busy" @click="clearFilters">Clear</button>
        </div>
      </form>
      <div v-if="data && cols.length" class="grid-host" :aria-busy="busy">
        <Grid
          :columns="cols"
          :rows="rowData"
          :row-keys="rowKeys"
          :edit="edits"
          :types="types"
          :dirty="dirty"
          :selectable="writable"
          :sort-field="tab.filters.sort"
          :sort-desc="tab.filters.desc"
          sort
          @change="edit"
          @sort="sort"
          @select="(r) => (selected = r)"
          @inspect="
            (r) => {
              inspect = r
              modal = 'inspect'
            }
          "
        />
      </div>
      <div v-else class="empty">{{ busy ? 'Loading data…' : 'No columns to display' }}</div>
      <Transition name="notification">
        <div v-if="changes.length" class="toolbar pending" @wheel="tiled && scrollAcross($event)">
          <Icon name="checklist" />
          <strong>{{ changes.length }} pending {{ changes.length === 1 ? 'change' : 'changes' }}</strong>
          <small
            v-for="type in ['update', 'insert', 'delete']"
            v-show="changes.some((c) => c.type === type)"
            :key="type"
          >
            {{ changes.filter((c) => c.type === type).length }} {{ type }}
          </small>
          <span class="spacer"></span>
          <button class="plain" :disabled="busy" @click="discard">Discard</button>
          <button :disabled="busy" @click="stage(true)"><Icon name="code" />Preview SQL</button>
          <button class="primary" :disabled="busy" @click="stage(false)">
            <Icon name="check" />Apply changes
          </button>
        </div>
      </Transition>
      <div class="toolbar paging" @wheel="tiled && scrollAcross($event)">
        <span v-if="data" class="page-count">
          <Icon :name="selected.length ? 'checklist' : 'view_list'" />
          <span
            >{{ selected.length ? selected.length + ' selected' : data.rows.length + ' rows on page'
            }}<template v-if="data.total !== null"> · {{ data.total }} total</template></span
          >
        </span>
        <button
          v-if="writable && selected.length"
          class="plain danger"
          type="button"
          :disabled="busy"
          @click="remove"
        >
          <Icon name="delete" />Delete selected
        </button>
        <span class="spacer"></span>
        <label class="check" title="Count rows">
          <input
            v-model="tab.filters.count"
            type="checkbox"
            aria-label="Count rows"
            :disabled="busy"
            @change="load()"
          />
          <span class="table-count-text">Count rows</span>
        </label>
        <select
          v-model.number="tab.filters.size"
          aria-label="Rows per page"
          :disabled="busy"
          @change="load(true)"
        >
          <option v-for="size in [25, 50, 100, 500]" :key="size" :value="size">{{ size }} / page</option>
        </select>
        <div class="page-stepper" aria-label="Table pagination">
          <button
            class="icon"
            aria-label="Previous page"
            :disabled="busy || tab.filters.page <= 1"
            @click="page(-1)"
          >
            <Icon name="chevron_left" />
          </button>
          <small>Page {{ tab.filters.page }}</small>
          <button
            class="icon"
            aria-label="Next page"
            :disabled="busy || !data || !data.hasNext"
            @click="page(1)"
          >
            <Icon name="chevron_right" />
          </button>
        </div>
      </div>
    </template>
    <div v-else-if="structure" class="structure">
      <div v-if="canModify" class="schema-controls">
        <template v-if="writable">
          <button @click="openSchema('Rename table')">Rename table</button>
          <button @click="openSchema('Add column')">Add column</button>
          <button @click="openSchema('Create index')">Create index</button>
          <button v-if="studio.config?.engine !== 'sqlite'" @click="openSchema('Create foreign key')">
            Create foreign key
          </button>
          <button @click="triggerTemplate">Create trigger in SQL editor</button>
        </template>
        <button class="danger" @click="openSchema('Drop object')">Drop {{ tab.entity.kind }}</button>
      </div>
      <section
        v-for="[label, source] in [
          ['Columns', structure.columns],
          ['Indexes', structure.indexes],
          ['Foreign keys', structure.foreignKeys],
          ['Triggers', structure.triggers],
        ] as [string, Row[]][]"
        :key="label"
      >
        <h2>{{ label }}</h2>
        <div v-if="!source.length" class="muted">None</div>
        <table v-else>
          <thead>
            <tr>
              <th v-for="col in Object.keys(source[0])" :key="col">{{ col.replaceAll('_', ' ') }}</th>
              <th v-if="writable">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, index) in source" :key="index">
              <td v-for="col in Object.keys(source[0])" :key="col">{{ display(row[col]) }}</td>
              <td v-if="writable" class="schema-controls">
                <template v-if="label === 'Columns'">
                  <button @click="openSchema('Rename column', row.name)">Rename</button>
                  <button class="danger" @click="openSchema('Drop column', row.name)">Drop</button>
                </template>
                <button
                  v-if="
                    label === 'Indexes' &&
                    (row.origin === 'c' || (row.index_name && row.index_name !== 'PRIMARY') || row.indexname)
                  "
                  class="danger"
                  @click="openSchema('Drop index', row.indexname || row.index_name || row.name)"
                >
                  Drop index
                </button>
                <button
                  v-if="label === 'Foreign keys' && (row.conname || row.constraint_name)"
                  class="danger"
                  @click="openSchema('Drop foreign key', row.conname || row.constraint_name)"
                >
                  Drop foreign key
                </button>
                <button
                  v-if="label === 'Triggers'"
                  class="danger"
                  @click="openSchema('Drop trigger', row.trigger_name || row.name)"
                >
                  Drop trigger
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>
    <div v-else class="empty">{{ busy ? 'Loading structure…' : 'No structure to display' }}</div>
    <Modal v-if="modal === 'preview'" title="Preview SQL" wide @close="modal = ''"
      ><div class="dialog-body" v-scroll-edges>
        <div v-for="(query, index) in preview" :key="index">
          <pre>{{ query.sql }};</pre>
          <small v-if="query.params.length" class="muted"
            >Parameters {{ JSON.stringify(query.params) }}</small
          >
        </div>
        <footer class="actions">
          <button @click="modal = ''">Close</button
          ><button class="primary" :disabled="busy" @click="stage(false)">Apply changes</button>
        </footer>
      </div></Modal
    >
    <Modal v-if="modal === 'inspect'" title="Table row" wide @close="modal = ''"
      ><div class="dialog-body" v-scroll-edges>
        <pre>{{ JSON.stringify(inspect, null, 2) }}</pre>
        <footer class="actions"><button @click="copyRow">Copy row as JSON</button></footer>
      </div></Modal
    >
    <SchemaDialog
      v-if="schemaAction"
      :entity="tab.entity"
      :structure="structure"
      :action="schemaAction"
      :object-name="schemaObject"
      @close="schemaAction = ''"
      @applied="changedSchema"
    />
    <Transfer
      v-if="modal === 'import' || modal === 'export'"
      :mode="modal"
      :columns="modal === 'import' ? insertable : cols"
      :entity="tab.entity"
      @close="modal = ''"
      @done="load()"
    />
  </section>
</template>
