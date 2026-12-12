<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { MysqlServerResult, MysqlServerSection } from '../../shared/mysqlTools'
import { api, display, useStudio } from '../store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

defineEmits<{ close: [] }>()
const studio = useStudio()
const sections = [
  ['overview', 'Overview'],
  ['sessions', 'Client connections'],
  ['variables', 'Server variables'],
  ['statements', 'Statement timings'],
] as const
const metrics: Record<string, string> = {
  Uptime: 'Uptime',
  Threads_connected: 'Connected threads',
  Threads_running: 'Running threads',
  Max_used_connections: 'Peak connections',
  Slow_queries: 'Slow queries',
  Questions: 'Statements received',
  Bytes_received: 'Data received',
  Bytes_sent: 'Data sent',
}
const section = ref<MysqlServerSection>('overview')
const snapshot = ref<MysqlServerResult>()
const search = ref('')
const busy = ref(false)
const error = ref('')
const visible = computed(() => {
  const rows = snapshot.value?.result.rows || []
  const term = search.value.trim().toLowerCase()
  return term
    ? rows.filter((row) => Object.values(row).some((value) => display(value).toLowerCase().includes(term)))
    : rows
})
async function load(next = section.value) {
  if (busy.value) return
  if (next !== section.value) {
    search.value = ''
    snapshot.value = undefined
  }
  section.value = next
  busy.value = true
  error.value = ''
  try {
    snapshot.value = await api.mysqlServer(next)
  } catch (cause) {
    error.value = (cause as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
  } finally {
    busy.value = false
  }
}
function metricValue(name: string, value: string) {
  const count = Number(value)
  if (!Number.isSafeInteger(count)) return value
  if (name === 'Uptime') {
    const hours = Math.floor(count / 3600)
    const mins = Math.floor((count % 3600) / 60)
    return (hours ? hours.toLocaleString() + ' h ' : '') + mins + ' min'
  }
  if (name === 'Bytes_received' || name === 'Bytes_sent') return count.toLocaleString() + ' bytes'
  return count.toLocaleString()
}
onMounted(() => load())
</script>

<template>
  <Modal title="MySQL server diagnostics" wide @close="$emit('close')">
    <div class="dialog-body mysql-server" :aria-busy="busy">
      <div class="native-actions">
        <nav class="segments" aria-label="MySQL server diagnostics">
          <button
            v-for="[key, name] in sections"
            :key="key"
            :class="{ selected: section === key }"
            :disabled="busy"
            :aria-pressed="section === key"
            @click="load(key)"
          >
            {{ name }}
          </button>
        </nav>
        <span class="spacer"></span>
        <button :disabled="busy" @click="load()"><Icon name="refresh" />Refresh</button>
      </div>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <p v-if="busy && !snapshot" role="status">Loading server data…</p>
      <template v-if="snapshot">
        <div v-if="section === 'overview'" class="mysql-metrics">
          <dl v-for="row in visible" :key="row.Variable_name">
            <dt>{{ metrics[row.Variable_name] || row.Variable_name }}</dt>
            <dd>{{ metricValue(row.Variable_name, row.Value) }}</dd>
          </dl>
        </div>
        <template v-else>
          <label
            >Filter {{ sections.find(([key]) => key === section)?.[1].toLowerCase() }}
            <input v-model="search" type="search" />
          </label>
          <div v-if="visible.length" class="mysql-server-results" v-scroll-edges>
            <table>
              <thead>
                <tr>
                  <th v-for="column in snapshot.result.columns" :key="column" scope="col">{{ column }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, index) in visible" :key="index">
                  <td v-for="column in snapshot.result.columns" :key="column">{{ display(row[column]) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="muted">{{ search ? 'No matches.' : 'The server returned no rows.' }}</p>
          <p v-if="section === 'sessions'" class="muted">
            Visible connections depend on your MySQL privileges.
          </p>
          <p v-if="section === 'statements'" class="muted">
            Top 50 statement digests by cumulative execution time from Performance Schema.
          </p>
        </template>
        <p class="muted">
          {{ studio.status?.version }} · Updated {{ new Date(snapshot.capturedAt).toLocaleTimeString() }}
          <template v-if="snapshot.result.truncated">
            · First {{ snapshot.result.rows.length }} rows</template
          >
        </p>
      </template>
    </div>
  </Modal>
</template>
