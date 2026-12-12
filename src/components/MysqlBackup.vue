<script setup lang="ts">
import { computed, ref } from 'vue'
import type { MysqlBackupOptions } from '../../shared/mysqlTools'
import { api, plain, useStudio } from '../store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

defineEmits<{ close: [] }>()
const studio = useStudio()
const mode = ref<'backup' | 'restore'>('backup')
const options = ref<MysqlBackupOptions>({
  schema: studio.completionSchema || studio.config?.database || '',
  contents: 'structure-data',
  routines: false,
  events: false,
})
const busy = ref(false)
const canceling = ref(false)
const status = ref('')
const error = ref('')
const schemas = computed(() => [...new Set([...studio.databases, options.value.schema].filter(Boolean))])
const readonly = computed(() => Boolean(studio.config?.readOnly))
function changeMode(next: 'backup' | 'restore') {
  mode.value = next
  status.value = ''
  error.value = ''
}
function errorText(cause: unknown) {
  return (cause as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
}
async function transfer() {
  if (busy.value || (mode.value === 'restore' && readonly.value)) return
  busy.value = true
  canceling.value = false
  error.value = ''
  status.value = ''
  try {
    if (mode.value === 'backup') {
      const result = await api.backupMysql(plain(options.value))
      if (result) status.value = 'Saved ' + result.path + ' (' + result.bytes.toLocaleString() + ' bytes)'
    } else {
      const file = await api.restoreMysql(options.value.schema)
      if (file) {
        status.value = 'Restored ' + file
        await studio.loadEntities().catch(studio.report)
      }
    }
  } catch (cause) {
    error.value = errorText(cause)
  } finally {
    busy.value = false
  }
}
async function cancel() {
  if (canceling.value) return
  try {
    canceling.value = await api.cancelMysqlTransfer()
  } catch (cause) {
    error.value = errorText(cause)
  }
}
</script>

<template>
  <Modal title="MySQL backup and restore" :busy="busy" @close="$emit('close')">
    <form class="dialog-body" @submit.prevent="transfer">
      <nav class="segments" aria-label="MySQL transfer mode">
        <button
          type="button"
          :class="{ selected: mode === 'backup' }"
          :aria-pressed="mode === 'backup'"
          :disabled="busy"
          @click="changeMode('backup')"
        >
          <Icon name="download" />Back up
        </button>
        <button
          type="button"
          :class="{ selected: mode === 'restore' }"
          :aria-pressed="mode === 'restore'"
          :disabled="busy || readonly"
          @click="changeMode('restore')"
        >
          <Icon name="upload" />Restore
        </button>
      </nav>
      <label
        >{{ mode === 'backup' ? 'Source schema' : 'Default target schema' }}
        <select v-model="options.schema" :disabled="busy" required>
          <option v-for="schema in schemas" :key="schema">{{ schema }}</option>
        </select>
      </label>
      <template v-if="mode === 'backup'">
        <label
          >Include
          <select v-model="options.contents" :disabled="busy">
            <option value="structure-data">Structure and data</option>
            <option value="structure">Structure only</option>
            <option value="data">Data only</option>
          </select>
        </label>
        <div v-if="options.contents !== 'data'" class="native-actions">
          <label class="check"
            ><input v-model="options.routines" type="checkbox" :disabled="busy" />Stored routines</label
          >
          <label class="check"
            ><input v-model="options.events" type="checkbox" :disabled="busy" />Scheduled events</label
          >
        </div>
        <p v-if="readonly" class="muted">Restore is available on writable connections.</p>
      </template>
      <p v-else class="muted">
        Choose a trusted SQL dump. Use an empty target schema when restoring a structure-and-data backup.
      </p>
      <p v-if="status" role="status" class="mysql-transfer-message">{{ status }}</p>
      <p v-if="error" role="alert" class="error mysql-transfer-message">{{ error }}</p>
      <footer class="actions">
        <button v-if="busy" type="button" :disabled="canceling" @click="cancel">
          {{ canceling ? 'Stopping…' : 'Stop transfer' }}
        </button>
        <button class="primary" :disabled="busy || !options.schema">
          {{ busy ? 'Transfer in progress…' : mode === 'backup' ? 'Save SQL dump…' : 'Choose SQL dump…' }}
        </button>
      </footer>
    </form>
  </Modal>
</template>
