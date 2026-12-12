<script setup lang="ts">
import { computed, ref } from 'vue'
import { api, useStudio } from '../store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const props = defineProps<{
  databases: string[]
  active: string
  refresh: () => Promise<void>
  release?: (name: string) => Promise<boolean>
}>()
defineEmits<{ close: [] }>()
const studio = useStudio()
const mongo = computed(() => studio.config?.engine === 'mongodb')
const locked = computed(() => Boolean(studio.config?.readOnly))
const selected = ref(props.active)
const choices = computed(() => [...new Set([...props.databases, props.active].filter(Boolean))])
const mode = ref<'manage' | 'import' | 'drop'>('manage')
const name = ref('')
const firstCollection = ref('')
const sourceDatabase = ref('')
const destination = ref('')
const confirmation = ref('')
const busy = ref('')
const stopping = ref(false)
const status = ref('')
const error = ref('')

async function perform(action: string, operation: () => Promise<void>) {
  if (busy.value) return
  busy.value = action
  stopping.value = false
  status.value = ''
  error.value = ''
  try {
    await operation()
  } catch (cause) {
    error.value = (cause as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
  } finally {
    busy.value = ''
  }
}
function create() {
  const database = name.value.trim()
  return perform('Creating…', async () => {
    await api.changeDatabase({ action: 'create', name: database, collection: firstCollection.value.trim() })
    name.value = ''
    firstCollection.value = ''
    selected.value = database
    status.value = 'Created ' + database
    await props.refresh()
  })
}
function startImport() {
  status.value = ''
  error.value = ''
  destination.value = selected.value
  sourceDatabase.value = selected.value
  mode.value = 'import'
}
function startDrop() {
  status.value = ''
  error.value = ''
  confirmation.value = ''
  mode.value = 'drop'
}
function importDatabase() {
  return perform('Importing…', async () => {
    const database = mongo.value ? destination.value.trim() : destination.value
    const path = await api.importDatabase(database, mongo.value ? sourceDatabase.value.trim() : undefined)
    if (!path) return
    status.value = 'Imported into ' + database
    selected.value = database
    mode.value = 'manage'
    await props.refresh()
  })
}
function exportDatabase() {
  return perform('Exporting…', async () => {
    const path = await api.exportDatabase(selected.value)
    if (path) status.value = 'Saved ' + path
  })
}
function drop() {
  return perform('Dropping…', async () => {
    const database = selected.value
    if (confirmation.value !== database || (props.release && !(await props.release(database)))) return
    await api.changeDatabase({ action: 'drop', name: database })
    selected.value = ''
    confirmation.value = ''
    status.value = 'Dropped ' + database
    mode.value = 'manage'
    await props.refresh()
  })
}
async function stop() {
  try {
    stopping.value = await api.cancelDatabaseTransfer()
  } catch (cause) {
    error.value = (cause as Error).message
  }
}
</script>

<template>
  <Modal title="Manage databases" :busy="!!busy" @close="$emit('close')">
    <div class="dialog-body database-manager">
      <template v-if="mode === 'manage'">
        <section class="database-manager-section">
          <label>Database
            <select v-model="selected" :disabled="!!busy">
              <option value="">Choose a database</option>
              <option v-for="database in choices" :key="database" :value="database">{{ database }}</option>
            </select>
          </label>
          <div class="native-actions">
            <button :disabled="!!busy || !selected" @click="exportDatabase"><Icon name="download" />Export…</button>
            <button :disabled="!!busy || locked || (!selected && !mongo)" @click="startImport">
              <Icon name="upload" />Import…
            </button>
            <button
              class="danger"
              :disabled="!!busy || locked || !selected"
              @click="startDrop"
            >
              <Icon name="delete" />Drop…
            </button>
          </div>
        </section>
        <form v-if="!locked" class="database-manager-section database-create" @submit.prevent="create">
          <h3>Create a database</h3>
          <label>Database name<input v-model="name" required :disabled="!!busy" spellcheck="false" /></label>
          <label v-if="mongo">
            First collection<input v-model="firstCollection" required :disabled="!!busy" spellcheck="false" />
          </label>
          <button class="primary" :disabled="!!busy || !name.trim() || (mongo && !firstCollection.trim())">
            <Icon name="add" />Create database
          </button>
        </form>
        <p v-else class="muted">Read-only mode allows export.</p>
      </template>
      <form v-else-if="mode === 'drop'" class="database-manager-section" @submit.prevent="drop">
        <p>Drop <strong>{{ selected }}</strong> and permanently delete its data from {{ studio.config?.host }}?</p>
        <label>Type the database name to confirm
          <input v-model="confirmation" :disabled="!!busy" spellcheck="false" autocomplete="off" />
        </label>
        <footer class="actions">
          <button type="button" :disabled="!!busy" @click="mode = 'manage'; error = ''">Back</button>
          <button class="danger" :disabled="!!busy || locked || confirmation !== selected">Drop database</button>
        </footer>
      </form>
      <form v-else class="database-manager-section" @submit.prevent="importDatabase">
        <template v-if="mongo">
          <label>Database name in the archive
            <input v-model="sourceDatabase" :disabled="!!busy" required spellcheck="false" />
          </label>
          <label>Target database
            <input v-model="destination" :disabled="!!busy" required spellcheck="false" />
          </label>
        </template>
        <p v-else>Import a backup into <strong>{{ destination }}</strong>. Use an empty database for a full restore.</p>
        <footer class="actions">
          <button type="button" :disabled="!!busy" @click="mode = 'manage'; error = ''">Back</button>
          <button class="primary" :disabled="!!busy || locked || !destination.trim() || (mongo && !sourceDatabase.trim())">
            Choose backup…
          </button>
        </footer>
      </form>
      <div v-if="busy || status" class="native-actions">
        <p role="status" class="mysql-transfer-message">{{ status || busy }}</p>
        <button v-if="busy === 'Exporting…' || busy === 'Importing…'" :disabled="stopping" @click="stop">
          {{ stopping ? 'Stopping…' : 'Stop transfer' }}
        </button>
      </div>
      <p v-if="error" role="alert" class="error mysql-transfer-message">{{ error }}</p>
    </div>
  </Modal>
</template>
