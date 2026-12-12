<script setup lang="ts">
import { ref } from 'vue'
import { api, plain, useStudio } from '../store'
import type { Entity, Query, Result, Row } from '../../shared/types'
import Modal from './Modal.vue'
const props = defineProps<{
  entity?: Entity
  result?: Result
  query?: Query
  columns?: string[]
  mode: 'import' | 'export'
}>()
const emit = defineEmits<{ close: []; done: [] }>()
const studio = useStudio(),
  format = ref('csv'),
  target = ref('query_result'),
  path = ref(''),
  rows = ref<Row[]>([]),
  mapping = ref<Record<string, string>>({}),
  busy = ref(false),
  error = ref('')
async function choose() {
  busy.value = true
  error.value = ''
  try {
    const file = await api.pick('import')
    if (!file) return
    rows.value = await api.sample(file)
    path.value = file
    mapping.value = Object.fromEntries(
      Object.keys(rows.value[0] || {}).map((name) => [name, props.columns?.includes(name) ? name : '']),
    )
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function run() {
  busy.value = true
  error.value = ''
  try {
    const count =
      props.mode === 'export'
        ? props.query
          ? await api.queryToFile(plain(props.query), format.value, target.value)
          : await api.export(
              format.value,
              props.entity ? plain(props.entity) : null,
              props.result ? plain(props.result) : null,
              target.value,
            )
        : await api.import(path.value, plain(props.entity!), plain(mapping.value))
    if (count !== null) {
      studio.notify(count + ' rows ' + (props.mode === 'export' ? 'exported' : 'imported'))
      emit('done')
      emit('close')
    }
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal
    :title="
      mode === 'export'
        ? query
          ? 'Run query to file'
          : 'Export ' + (entity?.name || 'results')
        : 'Import into ' + entity?.name
    "
    @close="!busy && emit('close')"
  >
    <form class="dialog-body" @submit.prevent="run">
      <template v-if="mode === 'export'">
        <label
          >Format<select v-model="format">
            <option value="csv">CSV</option>
            <option value="json">JSON array</option>
            <option value="ndjson">Newline-delimited JSON</option>
            <option value="sql">SQL INSERT statements</option>
            <option value="md">Markdown table</option>
          </select></label
        >
        <label v-if="format === 'sql' && !entity">Destination table<input v-model="target" required /></label>
        <p v-if="result?.truncated" class="muted">
          This result contains the first {{ result.rows.length.toLocaleString() }} rows.
        </p>
      </template>
      <template v-else>
        <button type="button" :disabled="busy" @click="choose">Choose CSV or JSON…</button>
        <div v-if="path" class="muted">{{ path }}</div>
        <div v-for="(_, name) in mapping" :key="name" class="mapping">
          <span
            >{{ name }} <small>{{ rows[0]?.[name] }}</small></span
          ><select v-model="mapping[name]" :aria-label="'Destination for ' + name">
            <option value="">Skip</option>
            <option v-for="column in columns" :key="column">{{ column }}</option>
          </select>
        </div>
        <div v-if="path && !rows.length">The file has no data rows.</div>
      </template>
      <div v-if="error" class="error" role="alert">{{ error }}</div>
      <footer class="actions">
        <button type="button" :disabled="busy" @click="emit('close')">Cancel</button
        ><button
          class="primary"
          :disabled="busy || (mode === 'import' && !Object.values(mapping).some(Boolean))"
        >
          {{ busy ? 'Working…' : mode === 'export' ? 'Choose destination…' : 'Import rows' }}
        </button>
      </footer>
    </form>
  </Modal>
</template>
