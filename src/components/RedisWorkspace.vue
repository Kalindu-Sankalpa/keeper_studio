<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  redisReadCommands,
  redisWriteCommands,
  type RedisKey,
  type RedisPage,
  type RedisValue,
} from '../../shared/native'
import { api, plain, useStudio } from '../store'
import Icon from './Icon.vue'
import DatabaseList from './DatabaseList.vue'

defineProps<{ collapsed: boolean; switching: boolean }>()
defineEmits<{ select: [name: string] }>()
const studio = useStudio()
const pattern = ref('*')
const applied = ref('*')
const pages = ref<RedisPage[]>([])
const page = ref(0)
const current = computed(() => pages.value[page.value])
const key = ref<RedisKey>()
const value = ref<RedisValue>()
const offset = ref(0)
const seconds = ref<number>()
const mode = ref('Keys')
const busy = ref(false)
const databases = ref<string[]>([])
const databaseInput = ref('')
const command = ref('["PING"]')
const output = ref('')
const available = computed(() =>
  studio.config?.readOnly ? redisReadCommands : [...redisReadCommands, ...redisWriteCommands],
)
const expiry = computed(() => {
  if (value.value?.ttl === -2) return 'Key no longer exists'
  if (value.value?.ttl === -1) return 'No expiration'
  return value.value ? 'TTL ' + Math.ceil(value.value.ttl / 1000) + ' s' : ''
})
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
async function scan() {
  const next = pattern.value || '*'
  const result = await api.redisKeys(next, '0', [])
  applied.value = next
  pages.value = [result]
  page.value = 0
}
async function nextPage() {
  const prior = current.value
  if (page.value + 1 === pages.value.length)
    pages.value.push(await api.redisKeys(applied.value, prior.cursor, plain(prior.pending)))
  page.value++
}
async function inspect(entry: RedisKey) {
  const result = await api.redisValue(entry.id, 0, '0')
  mode.value = 'Keys'
  key.value = entry
  value.value = result
  offset.value = 0
  seconds.value = undefined
}
async function nextValue() {
  if (!key.value || !value.value) return
  const nextOffset = offset.value + (value.value.type === 'string' ? 8192 : 50)
  value.value = await api.redisValue(key.value.id, nextOffset, value.value.cursor || '0')
  offset.value = nextOffset
}
async function expiryChange(next: number | null) {
  if (!key.value) return
  const changed = await api.redisTtl(key.value.id, next)
  await inspect(key.value)
  studio.notify(
    changed ? (next === null ? 'Expiration removed' : 'Expiration updated') : 'Expiration did not change',
  )
}
async function execute() {
  output.value = ''
  output.value = (await api.redisCommand(command.value)).text
}
async function copy(text: string) {
  await navigator.clipboard.writeText(text)
}
async function listDatabases() {
  databases.value = await api.redisDatabases()
}
onMounted(() => task(async () => {
  await listDatabases()
  await scan()
}))
</script>

<template>
  <div class="workspace native-workspace" :class="{ collapsed }" :aria-busy="busy">
    <aside id="studio-sidebar" class="sidebar" :inert="collapsed" :aria-hidden="collapsed || undefined">
      <DatabaseList
        :databases="databases"
        :active="studio.config?.database || '0'"
        :busy="busy || switching"
        numbered
        @select="$emit('select', $event)"
        @refresh="task(listDatabases)"
      />
      <form class="database-by-name" @submit.prevent="$emit('select', String(Number(databaseInput)))">
        <label>Database number<input v-model="databaseInput" inputmode="numeric" pattern="[0-9]+" required /></label>
        <button :disabled="busy || switching">Browse database</button>
      </form>
      <div class="panel-title">
        Keys
        <button class="icon" aria-label="Refresh Redis keys" :disabled="busy" @click="task(scan)">
          <Icon name="refresh" />
        </button>
      </div>
      <form class="native-sidebar-form" @submit.prevent="task(scan)">
        <label>Key pattern<input v-model="pattern" placeholder="session:*" spellcheck="false" /></label>
        <button :disabled="busy"><Icon name="search" />Scan keys</button>
      </form>
      <div class="native-tree" v-scroll-edges>
        <button
          v-for="entry in current?.keys"
          :key="entry.id"
          class="plain native-item"
          :class="{ selected: key?.id === entry.id }"
          :aria-pressed="key?.id === entry.id"
          :disabled="busy"
          @click="task(() => inspect(entry))"
        >
          <Icon name="key" /><span>{{ entry.name || '(empty key)' }}</span>
        </button>
        <p v-if="current && !current.keys.length" class="native-hint">
          {{ current.cursor ? 'No matches in this batch.' : 'No keys in this batch.' }}
        </p>
      </div>
      <div class="native-footer">
        <button aria-label="Previous key page" :disabled="busy || !page" @click="page--">
          <Icon name="chevron_left" />
        </button>
        <span class="spacer"></span><span>Page {{ page + 1 }}</span
        ><span class="spacer"></span>
        <button
          aria-label="Next key page"
          :disabled="busy || (!current?.cursor && !current?.pending.length)"
          @click="task(nextPage)"
        >
          <Icon name="chevron_right" />
        </button>
      </div>
    </aside>
    <main class="native-main">
      <header class="native-heading">
        <div>
          <p>Redis · DB {{ studio.config?.database || '0' }}</p>
          <h1>
            {{ mode === 'Console' ? 'Command console' : key ? key.name || '(empty key)' : 'Key browser' }}
          </h1>
        </div>
        <nav class="segments" aria-label="Redis workspace">
          <button
            v-for="tab in ['Keys', 'Console']"
            :key="tab"
            :class="{ selected: tab === mode }"
            :aria-pressed="tab === mode"
            :disabled="busy"
            @click="mode = tab"
          >
            <Icon :name="tab === 'Console' ? 'terminal' : 'key'" />{{ tab }}
          </button>
        </nav>
      </header>
      <template v-if="mode === 'Console'">
        <form class="native-query" @submit.prevent="task(execute)">
          <label
            >Command arguments (JSON array)<textarea v-model="command" rows="3" required spellcheck="false" />
          </label>
          <div class="native-actions">
            <button class="primary" :disabled="busy"><Icon name="play_arrow" />Run command</button>
            <button v-if="output" type="button" @click="task(() => copy(output))">
              <Icon name="content_copy" />Copy result
            </button>
          </div>
          <details>
            <summary>Supported commands</summary>
            <p>{{ available.join(', ') }}</p>
          </details>
        </form>
        <div class="native-results" v-scroll-edges aria-label="Redis command result">
          <pre v-if="output">{{ output }}</pre>
        </div>
      </template>
      <template v-else-if="key && value">
        <div class="native-query">
          <div class="native-actions">
            <span class="native-chip">{{ value.type }}</span
            ><span>{{ expiry }}</span>
            <button :disabled="busy" @click="task(() => inspect(key!))">
              <Icon name="refresh" />Refresh key
            </button>
            <button @click="task(() => copy(value!.text))"><Icon name="content_copy" />Copy value</button>
          </div>
          <form
            v-if="!studio.config?.readOnly && value.type !== 'none'"
            class="native-actions"
            @submit.prevent="task(() => expiryChange(seconds!))"
          >
            <label class="native-inline"
              >Expires in seconds<input
                v-model.number="seconds"
                type="number"
                min="1"
                max="2147483647"
                required
            /></label>
            <button :disabled="busy">Set expiration</button>
            <button type="button" :disabled="busy || value.ttl < 0" @click="task(() => expiryChange(null))">
              Remove expiration
            </button>
          </form>
        </div>
        <div class="native-results" v-scroll-edges aria-label="Redis value">
          <pre>{{ value.text }}</pre>
        </div>
        <footer v-if="offset || value.hasNext" class="native-footer">
          <button :disabled="busy || !offset" @click="task(() => inspect(key!))">First value page</button>
          <button :disabled="busy || !value.hasNext" @click="task(nextValue)">Next value page</button>
        </footer>
      </template>
      <div v-else class="native-empty">
        <Icon name="key" />
        <p>Select a key to inspect its value and expiration.</p>
      </div>
    </main>
  </div>
</template>
