<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { formatDialect, mysql, postgresql, sqlite } from 'sql-formatter'
import { sqlEngine, type Query, type Row } from '../../shared/types'
import { bindSql, quote, scan, statements } from '../../shared/sql'
import { api, display, plain, useStudio, type Tab } from '../store'
import SqlEditor from './SqlEditor.vue'
import Grid from './Grid.vue'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import Transfer from './Transfer.vue'
import { scrollAcross } from '../scrollEdges'
const props = defineProps<{ tab: Extract<Tab, { kind: 'query' }>; tiled?: boolean }>()
const studio = useStudio(),
  editor = ref<InstanceType<typeof SqlEditor>>(),
  split = ref<number>(),
  splitHost = ref<HTMLDivElement>()
const engine = computed(() => sqlEngine(studio.config?.engine)),
  current = computed(() => props.tab.results[props.tab.result])
const queryBusy = computed(() => studio.queryTabs.some((tab) => tab.running))
const splitRatio = computed(() => split.value ?? (props.tiled ? 54 : 42))
const modal = ref(''),
  queryName = ref(''),
  queryFolder = ref(''),
  params = ref<Record<string, string>>({}),
  pending = ref<string[]>([]),
  inspected = ref<Row>(),
  fileQuery = ref<Query>(),
  plan = ref(''),
  fileBusy = ref(false)
let runMode: 'run' | 'file' | 'explain' = 'run'
let drag: { pointer: number; y: number; start: number } | undefined
function startResize(e: PointerEvent) {
  if (e.button !== 0) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag = { pointer: e.pointerId, y: e.clientY, start: splitRatio.value }
}
function move(e: PointerEvent) {
  if (e.pointerId !== drag?.pointer || !splitHost.value?.clientHeight) return
  split.value = Math.min(
    78,
    Math.max(18, drag.start + (100 * (e.clientY - drag.y)) / splitHost.value.clientHeight),
  )
}
function stop(e: PointerEvent) {
  if (e.pointerId === drag?.pointer) drag = undefined
}
function run(single = false, mode: typeof runMode = 'run') {
  if (queryBusy.value) return
  const selection = editor.value?.selection(),
    source = selection || props.tab.sql
  const parts = statements(source, engine.value)
  if (single && !selection) {
    const cursor = editor.value?.cursor() || 0
    const found =
      parts.find((p) => p.start <= cursor && cursor <= p.end) ||
      parts.find((p) => p.start > cursor) ||
      parts.at(-1)
    pending.value = found ? [found.sql] : []
  } else pending.value = parts.map((p) => p.sql)
  if (!pending.value.length) return
  runMode = mode
  if (mode !== 'run' && pending.value.length !== 1) {
    props.tab.error = 'Select one statement or place the cursor inside it.'
    return
  }
  const names = [
    ...new Set(pending.value.flatMap((s) => scan(s, engine.value).parameters.map((p) => p.name))),
  ]
  params.value = Object.fromEntries(names.map((name) => [name, '']))
  if (names.length) modal.value = 'params'
  else void execute()
}
function typed(text: string) {
  if (!text) return ''
  if (/^-?\d+$/.test(text.trim()) && !Number.isSafeInteger(Number(text))) return text.trim()
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
async function execute() {
  modal.value = ''
  props.tab.running = true
  props.tab.error = ''
  inspected.value = undefined
  try {
    const values = Object.fromEntries(Object.entries(params.value).map(([name, text]) => [name, typed(text)]))
    const queries = pending.value.map((s) => bindSql(s, engine.value, values))
    if (runMode === 'explain') {
      plan.value = await api.explain(queries[0])
      modal.value = 'plan'
      return
    }
    if (runMode === 'file') {
      fileQuery.value = queries[0]
      modal.value = 'query-to-file'
      return
    }
    const outcome = await api.query(queries, pending.value.join(';\n'), props.tab.id)
    props.tab.transaction = outcome.transaction
    props.tab.error = outcome.error || ''
    props.tab.results = outcome.results
    props.tab.result = 0
    studio.stats = props.tab.results.reduce((sum, r) => sum + r.ms, 0) + ' ms'
    await studio.reloadLists()
    if (outcome.transaction === 'idle') await studio.loadEntities().catch(studio.report)
  } catch (e) {
    props.tab.error = (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
  } finally {
    props.tab.running = false
  }
}
function transaction(statement: string) {
  runMode = 'run'
  pending.value = [statement]
  params.value = {}
  void execute()
}
function formatSql() {
  try {
    props.tab.sql = formatDialect(props.tab.sql, {
      dialect: { postgres: postgresql, mysql, sqlite }[engine.value],
    })
  } catch (e) {
    studio.report(e)
  }
}
function save() {
  queryName.value = props.tab.title
  queryFolder.value = props.tab.folder
  modal.value = 'save'
}
async function saveFile(saveAs = false) {
  if (fileBusy.value) return
  fileBusy.value = true
  const tab = props.tab
  const sql = tab.sql
  try {
    const file = await api.saveScript(sql, saveAs || !tab.file ? undefined : plain(tab.file))
    if (file) {
      Object.assign(tab, { file, title: file.name, savedSql: sql })
      modal.value = ''
      studio.rememberWorkspace()
      studio.notify('SQL file saved')
    }
  } catch (error) {
    studio.report(error)
  } finally {
    fileBusy.value = false
  }
}
async function reloadFile() {
  const tab = props.tab
  if (
    !tab.file ||
    fileBusy.value ||
    (studio.dirty(tab) && !confirm('Discard your edits and reload from disk?'))
  )
    return
  fileBusy.value = true
  try {
    const { file, sql } = await api.reloadScript(tab.file.id)
    Object.assign(tab, { file, sql, savedSql: sql })
    modal.value = ''
    studio.notify('SQL file reloaded')
  } catch (error) {
    studio.report(error)
  } finally {
    fileBusy.value = false
  }
}
async function saveNow() {
  try {
    const id = await api.saveQuery({
      id: props.tab.queryId,
      name: queryName.value.trim(),
      sql: props.tab.sql,
      folder: queryFolder.value,
    })
    Object.assign(props.tab, {
      queryId: id,
      folder: queryFolder.value.trim(),
      ...(props.tab.file ? {} : { title: queryName.value.trim(), savedSql: props.tab.sql }),
    })
    await studio.reloadLists()
    modal.value = ''
    studio.notify('Query saved')
  } catch (e) {
    studio.report(e)
  }
}
function copyTable(format: 'markdown' | 'spreadsheet') {
  const result = current.value
  if (!result?.columns.length) return
  const escape = (value: unknown) => {
    const text = value == null ? '' : display(value)
    return format === 'markdown'
      ? text.replaceAll('|', '\\|').replace(/\r?\n/g, '<br>')
      : /["\t\r\n]/.test(text)
        ? '"' + text.replaceAll('"', '""') + '"'
        : text
  }
  const lines = [result.columns, ...result.rows.map((row) => result.columns.map((column) => row[column]))]
  const text =
    format === 'markdown'
      ? [lines[0], result.columns.map(() => '---'), ...lines.slice(1)]
          .map((line) => '| ' + line.map(escape).join(' | ') + ' |')
          .join('\n')
      : lines.map((line) => line.map(escape).join('\t')).join('\n')
  void navigator.clipboard
    .writeText(text)
    .then(() => studio.notify('Copied results'))
    .catch(studio.report)
}
async function cancel() {
  try {
    if (await api.cancel(props.tab.id)) {
      if (engine.value === 'sqlite') props.tab.transaction = 'idle'
      studio.notify('Cancellation requested')
    }
  } catch (e) {
    studio.report(e)
  }
}
function copy(asSql = false) {
  if (!inspected.value) return
  const row = inspected.value,
    cols = Object.keys(row)
  const text = asSql
    ? 'INSERT INTO ' +
      quote(engine.value, 'query_result') +
      ' (' +
      cols.map((k) => quote(engine.value, k)).join(', ') +
      ') VALUES (' +
      cols
        .map((k) =>
          row[k] == null
            ? 'NULL'
            : typeof row[k] === 'number'
              ? String(row[k])
              : "'" + display(row[k]).replaceAll("'", "''") + "'",
        )
        .join(', ') +
      ');'
    : JSON.stringify(row, null, 2)
  void navigator.clipboard.writeText(text)
}
function shortcuts(e: KeyboardEvent) {
  if (
    studio.tabId !== props.tab.id ||
    modal.value ||
    document.querySelector('dialog[open]') ||
    e.defaultPrevented
  )
    return
  if (e.ctrlKey && e.key === 'Enter') {
    e.preventDefault()
    run(e.shiftKey)
  }
  if (e.ctrlKey && e.key.toLowerCase() === 's') {
    e.preventDefault()
    if (e.shiftKey) void saveFile(true)
    else if (props.tab.file) void saveFile()
    else save()
  }
}
onMounted(() => {
  window.addEventListener('keydown', shortcuts)
})
onUnmounted(() => {
  window.removeEventListener('keydown', shortcuts)
})

function selectResult(index: number) {
  props.tab.result = index
  inspected.value = undefined
}
function copyPlan() {
  void navigator.clipboard.writeText(plan.value).catch(studio.report)
}
</script>
<template>
  <section class="query-workspace" :class="{ 'query-tiled': tiled }" ref="splitHost">
    <div v-if="tab.transaction !== 'idle'" class="toolbar pending" role="status">
      <strong>{{ tab.transaction === 'failed' ? 'Transaction failed' : 'Transaction open' }}</strong>
      <span class="spacer"></span>
      <button :disabled="tab.running || tab.transaction === 'failed'" @click="transaction('COMMIT')">
        Commit
      </button>
      <button :disabled="tab.running" @click="transaction('ROLLBACK')">Roll back</button>
    </div>
    <section class="query-top" :style="{ flexBasis: splitRatio + '%' }">
      <div class="toolbar query-actions" @wheel="tiled && scrollAcross($event)">
        <button class="primary" :disabled="queryBusy" @click="run()">
          <Icon name="play_arrow" />Run SQL <kbd>Ctrl ↵</kbd></button
        ><button :disabled="queryBusy" aria-label="Run statement" title="Run statement" @click="run(true)">
          <Icon name="code" /><span class="action-text">Run statement</span></button
        ><button
          :disabled="queryBusy || tab.transaction !== 'idle'"
          aria-label="Explain"
          title="Explain"
          @click="run(true, 'explain')"
        >
          <Icon name="science" /><span class="action-text">Explain</span></button
        ><button
          :disabled="queryBusy || tab.transaction !== 'idle'"
          aria-label="Run to file"
          title="Run to file"
          @click="run(true, 'file')"
        >
          <Icon name="download" /><span class="action-text">Run to file</span></button
        ><button
          v-if="tab.running && runMode === 'run'"
          aria-label="Cancel query"
          title="Cancel query"
          @click="cancel"
        >
          <Icon name="stop" /><span class="action-text">Cancel query</span></button
        ><span class="spacer"></span
        ><button aria-label="Format" title="Format" @click="formatSql">
          <Icon name="format_align_left" /><span class="action-text">Format</span></button
        ><button aria-label="Save query" title="Save query" @click="save">
          <Icon name="save" /><span class="action-text">Save query</span>
        </button>
        <button aria-label="SQL file" :title="tab.file?.path || 'SQL file actions'" @click="modal = 'file'">
          <Icon name="description" /><span class="action-text">SQL file</span>
        </button>
      </div>
      <SqlEditor v-model="tab.sql" ref="editor" />
    </section>
    <Modal v-if="modal === 'plan'" title="Estimated execution plan" wide @close="modal = ''">
      <div class="dialog-body native-editor">
        <pre>{{ plan }}</pre>
        <footer class="actions">
          <button @click="copyPlan"><Icon name="content_copy" />Copy plan</button>
        </footer>
      </div>
    </Modal>
    <Modal v-if="modal === 'file'" title="SQL file" @close="modal = ''">
      <div class="dialog-body">
        <p v-if="tab.file" class="muted">{{ tab.file.path }}</p>
        <footer class="actions">
          <button v-if="tab.file" :disabled="fileBusy" @click="reloadFile">Reload from disk</button>
          <button :disabled="fileBusy" @click="saveFile(true)">Save SQL as…</button>
          <button v-if="tab.file" class="primary" :disabled="fileBusy" @click="saveFile()">
            Save SQL file
          </button>
        </footer>
      </div>
    </Modal>
    <div
      class="splitter"
      role="separator"
      tabindex="0"
      aria-label="Resize editor and results"
      aria-orientation="horizontal"
      @pointerdown="startResize"
      @pointermove="move"
      @lostpointercapture="stop"
      @keydown.up.prevent="split = Math.max(18, splitRatio - 5)"
      @keydown.down.prevent="split = Math.min(78, splitRatio + 5)"
    ></div>
    <section class="results">
      <div class="toolbar results-bar" @wheel="tiled && scrollAcross($event)">
        <span class="results-title"><Icon name="table_chart" />Results</span
        ><button
          v-for="(r, index) in tab.results"
          :key="index"
          :class="{ selected: tab.result === index }"
          @click="selectResult(index)"
        >
          {{ index + 1 }}</button
        ><span class="spacer"></span
        ><small v-if="current"
          >{{ current.rows.length }} rows · {{ current.affected }} affected · {{ current.ms }} ms
          <template v-if="current.truncated">· first 10,000</template></small
        ><template v-if="current?.columns.length">
          <button
            class="plain result-action"
            aria-label="Copy table"
            title="Copy table"
            @click="copyTable('spreadsheet')"
          >
            <Icon name="content_copy" /><span class="action-text">Copy table</span>
          </button>
          <button
            class="plain result-action"
            aria-label="Copy Markdown"
            title="Copy Markdown"
            @click="copyTable('markdown')"
          >
            <Icon v-if="tiled" name="description" /><span class="action-text">Copy Markdown</span>
          </button>
          <button
            class="result-action"
            aria-label="Export results"
            title="Export results"
            @click="modal = 'export'"
          >
            <Icon name="download" /><span class="action-text">Export results</span>
          </button>
        </template>
      </div>
      <div v-if="tab.error" role="alert" class="error result-error">{{ tab.error }}</div>
      <div v-if="current?.columns.length" class="grid-host">
        <Grid
          :key="tab.result"
          :columns="current.columns"
          :rows="current.rows"
          local-sort
          @inspect="
            (r) => {
              inspected = r
              modal = 'inspect'
            }
          "
        />
      </div>
      <div v-else class="empty">
        <span class="empty-mark"><Icon :name="tab.running ? 'schedule' : 'table_view'" /></span>
        {{
          tab.running
            ? 'Executing query…'
            : current
              ? 'Statement completed.'
              : 'Run a query to see its results.'
        }}
      </div>
    </section>
    <Modal v-if="modal === 'params'" title="Query parameters" @close="modal = ''"
      ><form class="dialog-body" @submit.prevent="execute">
        <p class="muted">
          Enter a value for each parameter. JSON numbers, booleans and null retain their types.
        </p>
        <label v-for="(_, name) in params" :key="name">{{ name }}<input v-model="params[name]" /></label>
        <footer class="actions">
          <button type="button" @click="modal = ''">Cancel</button><button class="primary">Run query</button>
        </footer>
      </form></Modal
    >
    <Modal v-if="modal === 'save'" title="Save query" @close="modal = ''"
      ><form class="dialog-body" @submit.prevent="saveNow">
        <label>Query name<input v-model="queryName" required autofocus /></label>
        <label>Folder<input v-model="queryFolder" placeholder="Optional folder" /></label>
        <footer class="actions"><button class="primary">Save</button></footer>
      </form></Modal
    >
    <Modal v-if="modal === 'inspect' && inspected" title="Result row" wide @close="modal = ''"
      ><div class="dialog-body">
        <pre>{{ JSON.stringify(inspected, null, 2) }}</pre>
        <footer class="actions">
          <button @click="copy()">Copy row as JSON</button
          ><button @click="copy(true)">Copy row as SQL</button>
        </footer>
      </div></Modal
    >
    <Transfer
      v-if="modal === 'query-to-file' && fileQuery"
      mode="export"
      :query="fileQuery"
      @close="modal = ''"
    />
    <Transfer v-if="modal === 'export' && current" mode="export" :result="current" @close="modal = ''" />
  </section>
</template>
