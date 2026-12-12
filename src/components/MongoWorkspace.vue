<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { MongoCollection, MongoRequest, NativeResult } from '../../shared/native'
import { api, plain, useStudio } from '../store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import DatabaseList from './DatabaseList.vue'
import DatabaseManager from './DatabaseManager.vue'

defineProps<{ collapsed: boolean }>()
const studio = useStudio()
const databases = ref<string[]>([])
const database = ref('')
const databaseInput = ref('')
const manager = ref(false)
const collections = ref<MongoCollection[]>([])
const collection = ref<MongoCollection>()
const search = ref('')
const mode = ref<'Documents' | 'Aggregation' | 'Indexes'>('Documents')
const filter = ref('{}')
const sort = ref('{ "_id": 1 }')
const projection = ref('{}')
const pipeline = ref('[\n  { "$limit": 25 }\n]')
const size = ref(25)
const page = ref(0)
const lastFind = ref<Extract<MongoRequest, { filter: string }>>()
const result = ref<NativeResult>()
const resultKind = ref('')
const fullDocuments = ref(false)
const busy = ref(false)
const edit = ref('')
const original = ref('')
const source = ref('')
const databaseNames = computed(() => [...new Set([...databases.value, database.value].filter(Boolean))])
const visible = computed(() =>
  collections.value.filter((entry) => entry.name.toLowerCase().includes(search.value.trim().toLowerCase())),
)
const documents = computed<unknown[]>(() =>
  resultKind.value === 'find' && result.value ? JSON.parse(result.value.text) : [],
)
const canWrite = computed(() => !studio.config?.readOnly && collection.value?.type === 'collection')
async function task(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  studio.error = ''
  try {
    await work()
  } catch (error) {
    studio.report(error)
  } finally {
    busy.value = false
  }
}
async function catalog() {
  try {
    databases.value = await api.mongoDatabases()
  } catch {
    // Restricted accounts can still open a database by name.
    databases.value = []
  }
  if (database.value) await openDatabase(database.value)
}
async function openDatabase(selected: string) {
  const list = selected ? await api.mongoCollections(selected) : []
  if (selected !== database.value || !list.some((entry) => entry.name === collection.value?.name)) {
    collection.value = undefined
    clearResult()
  }
  if (selected !== database.value) search.value = ''
  database.value = selected
  collections.value = list
}
async function releaseDatabase(name: string) {
  if (database.value === name) await openDatabase('')
  return true
}
function clearResult() {
  result.value = undefined
  resultKind.value = ''
  lastFind.value = undefined
  fullDocuments.value = false
  page.value = 0
}
function path() {
  return { database: database.value, collection: collection.value?.name || '' }
}
async function find(request: Extract<MongoRequest, { filter: string }>) {
  const output = await api.mongoRun(request)
  result.value = output
  resultKind.value = request.type
  if (request.type === 'find') {
    lastFind.value = request
    page.value = request.page
    fullDocuments.value = !Object.keys(JSON.parse(request.projection || '{}')).length
  }
}
function query(type: 'find' | 'explain') {
  return find({
    ...path(),
    type,
    filter: filter.value,
    sort: sort.value,
    projection: projection.value,
    size: size.value,
    page: 0,
  })
}
function browse(entry: MongoCollection) {
  void task(async () => {
    collection.value = entry
    mode.value = 'Documents'
    filter.value = '{}'
    sort.value = '{ "_id": 1 }'
    projection.value = '{}'
    clearResult()
    await query('find')
  })
}
function paginate(direction: number) {
  const request = lastFind.value
  if (request) void task(() => find({ ...plain(request), page: page.value + direction }))
}
function switchMode(next: typeof mode.value) {
  if (next === mode.value) return
  mode.value = next
  clearResult()
  if (next === 'Indexes') void task(run)
}
async function run() {
  if (mode.value === 'Documents') return query('find')
  const type = mode.value === 'Indexes' ? 'indexes' : 'aggregate'
  result.value = await api.mongoRun(
    type === 'indexes'
      ? { ...path(), type }
      : { ...path(), type, pipeline: pipeline.value, size: size.value },
  )
  resultKind.value = type
}
function editDocument(action: 'insert' | 'replace' | 'delete', document?: unknown) {
  original.value = document ? JSON.stringify(document, null, 2) : ''
  source.value = original.value || '{}'
  edit.value = action
}
async function commit() {
  const type = edit.value
  if (type !== 'insert' && type !== 'replace' && type !== 'delete') return
  await api.mongoRun(
    type === 'insert'
      ? { ...path(), type, document: source.value }
      : type === 'delete'
        ? { ...path(), type, original: original.value }
        : { ...path(), type, document: source.value, original: original.value },
  )
  edit.value = ''
  studio.notify(
    type === 'insert' ? 'Document inserted' : type === 'delete' ? 'Document deleted' : 'Document saved',
  )
  if (lastFind.value) await find(plain(lastFind.value))
  else await run()
}
async function copy() {
  if (result.value) await navigator.clipboard.writeText(result.value.text)
}
onMounted(() => task(catalog))
</script>

<template>
  <div class="workspace native-workspace" :class="{ collapsed }" :aria-busy="busy">
    <aside id="studio-sidebar" class="sidebar" :inert="collapsed" :aria-hidden="collapsed || undefined">
      <DatabaseList
        :databases="databaseNames"
        :active="database"
        :busy="busy"
        manageable
        server-view
        @select="(name) => task(() => openDatabase(name))"
        @refresh="task(catalog)"
        @manage="manager = true"
      />
      <form class="database-by-name" @submit.prevent="task(() => openDatabase(databaseInput.trim()))">
        <label>MongoDB database<input v-model="databaseInput" required spellcheck="false" /></label>
        <button :disabled="busy || !databaseInput.trim()">Browse database</button>
      </form>
      <div v-if="database" class="panel-title">
        Collections
        <button class="icon" aria-label="Refresh MongoDB catalog" :disabled="busy" @click="task(catalog)">
          <Icon name="refresh" />
        </button>
      </div>
      <div v-if="database" class="native-tree" v-scroll-edges>
        <label>Filter collections<input v-model="search" type="search" /></label>
        <button
          v-for="entry in visible"
          :key="entry.name"
          class="plain native-item"
          :class="{ selected: collection?.name === entry.name }"
          :aria-pressed="collection?.name === entry.name"
          :disabled="busy"
          @click="browse(entry)"
        >
          <Icon :name="entry.type === 'view' ? 'visibility' : 'data_object'" /><span>{{ entry.name }}</span>
        </button>
        <p v-if="!visible.length" class="native-hint">
          {{ search ? 'No matching collections.' : 'No collections listed.' }}
        </p>
      </div>
    </aside>
    <main class="native-main">
      <template v-if="collection">
        <header class="native-heading">
          <div>
            <p>{{ database }}</p>
            <h1>{{ collection.name }}</h1>
          </div>
          <nav class="segments" aria-label="MongoDB workspace">
            <button
              v-for="tab in ['Documents', 'Aggregation', 'Indexes'] as const"
              :key="tab"
              :class="{ selected: tab === mode }"
              :aria-pressed="tab === mode"
              :disabled="busy"
              @click="switchMode(tab)"
            >
              {{ tab }}
            </button>
          </nav>
        </header>
        <section v-if="mode !== 'Indexes'" class="native-query">
          <div v-if="mode === 'Documents'" class="native-fields">
            <label>Filter<textarea v-model="filter" spellcheck="false" /></label>
            <label>Sort<textarea v-model="sort" spellcheck="false" /></label>
            <label>Projection<textarea v-model="projection" spellcheck="false" /></label>
          </div>
          <label v-else
            >Aggregation pipeline<textarea v-model="pipeline" rows="6" spellcheck="false" />
          </label>
          <div class="native-actions">
            <button class="primary" :disabled="busy" @click="task(run)">
              <Icon name="play_arrow" />{{ mode === 'Documents' ? 'Find documents' : 'Run pipeline' }}
            </button>
            <button v-if="mode === 'Documents'" :disabled="busy" @click="task(() => query('explain'))">
              <Icon name="science" />Explain find
            </button>
            <button v-if="mode === 'Documents' && canWrite" :disabled="busy" @click="editDocument('insert')">
              <Icon name="add" />Insert document
            </button>
            <span class="spacer"></span>
            <label class="native-inline"
              >Result limit
              <select v-model.number="size">
                <option :value="25">25</option>
                <option :value="50">50</option>
                <option :value="100">100</option>
              </select>
            </label>
          </div>
        </section>
        <div class="native-results" v-scroll-edges aria-label="MongoDB results">
          <template v-if="result">
            <template v-if="resultKind === 'find'">
              <article v-for="(document, i) in documents" :key="i" class="native-document">
                <div v-if="canWrite && fullDocuments" class="native-actions document-actions">
                  <button :disabled="busy" @click="editDocument('replace', document)">Edit document</button>
                  <button class="danger" :disabled="busy" @click="editDocument('delete', document)">
                    Delete document
                  </button>
                </div>
                <pre>{{ JSON.stringify(document, null, 2) }}</pre>
              </article>
              <p v-if="!documents.length" class="native-hint">No documents matched this filter.</p>
            </template>
            <pre v-else>{{ result.text }}</pre>
          </template>
          <p v-else class="native-hint">{{ busy ? 'Loading…' : 'Run a query to view results.' }}</p>
        </div>
        <footer class="native-footer">
          <span v-if="result?.count !== undefined"
            >{{ result.count }} {{ result.count === 1 ? 'document' : 'documents'
            }}{{ resultKind === 'aggregate' && result.hasNext ? ' · more available' : '' }}</span
          >
          <span v-if="resultKind === 'explain'">Query planner</span>
          <button v-if="result" @click="task(copy)"><Icon name="content_copy" />Copy Extended JSON</button>
          <span class="spacer"></span>
          <template v-if="resultKind === 'find'">
            <button :disabled="busy || !page" @click="paginate(-1)">Previous page</button>
            <span>Page {{ page + 1 }}</span>
            <button :disabled="busy || !result?.hasNext" @click="paginate(1)">Next page</button>
          </template>
        </footer>
      </template>
      <div v-else class="native-empty">
        <Icon name="data_object" />
        <h1>{{ database || studio.config?.name }}</h1>
        <p>{{ database ? 'Choose a collection to browse its documents.' : 'Choose a database from the sidebar to start working.' }}</p>
        <button v-if="!database" class="primary" @click="manager = true">
          <Icon name="tune" />Manage databases
        </button>
      </div>
    </main>
    <DatabaseManager
      v-if="manager"
      :databases="databases"
      :active="database"
      :refresh="catalog"
      :release="releaseDatabase"
      @close="manager = false"
    />
    <Modal
      v-if="edit"
      :title="
        edit === 'insert' ? 'Insert document' : edit === 'replace' ? 'Edit document' : 'Delete document'
      "
      wide
      @close="edit = ''"
    >
      <form class="dialog-body native-editor" @submit.prevent="task(commit)">
        <label v-if="edit !== 'delete'"
          >Document (Extended JSON)<textarea v-model="source" rows="14" required spellcheck="false" />
        </label>
        <template v-else
          ><p>Delete this document from {{ collection?.name }}?</p>
          <pre>{{ original }}</pre>
        </template>
        <footer class="actions">
          <button type="button" :disabled="busy" @click="edit = ''">Cancel</button>
          <button :class="edit === 'delete' ? 'danger' : 'primary'" :disabled="busy">
            {{ edit === 'delete' ? 'Delete permanently' : 'Save document' }}
          </button>
        </footer>
      </form>
    </Modal>
  </div>
</template>
