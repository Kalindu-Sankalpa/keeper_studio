<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { SchemaModel } from '../../shared/model'
import { compareSchemas } from '../../shared/schemaCompare'
import type { Entity } from '../../shared/types'
import { api, plain, useStudio } from '../store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const { connected } = defineProps<{ connected: boolean }>()
defineEmits<{ close: [] }>()
const studio = useStudio()
type Side = { model?: SchemaModel; schema: string; live: string; label: string }
const sides = ref<Side[]>([
  { schema: '', live: '', label: 'Baseline' },
  { schema: '', live: '', label: 'Target' },
])
const entities = ref<Entity[]>([])
const busy = ref(false)
const error = ref('')
const schemaNames = (objects: Entity[]) => [...new Set(objects.map((entry) => entry.schema))].sort()
const liveSchemas = computed(() => schemaNames(entities.value))
const differentEngines = computed(
  () =>
    sides.value.every((side) => side.model) && sides.value[0].model!.engine !== sides.value[1].model!.engine,
)
const differences = computed(() => {
  const [left, right] = sides.value
  if (!left.model || !right.model || differentEngines.value) return null
  return compareSchemas(left.model, right.model, left.schema, right.schema)
})
const summary = computed(
  () =>
    differences.value &&
    ['Added', 'Removed', 'Changed']
      .map(
        (kind) => differences.value!.filter((item) => item.type === kind).length + ' ' + kind.toLowerCase(),
      )
      .join(' · '),
)
async function task(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await work()
  } catch (cause) {
    error.value = (cause as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
  } finally {
    busy.value = false
  }
}
function assignModel(side: Side, model: SchemaModel) {
  side.model = model
  side.schema = schemaNames(model.objects.map((object) => object.entity))[0] || ''
}
function open(side: Side) {
  return task(async () => {
    const model = await api.openModel('model')
    if (model) assignModel(side, model)
  })
}
function capture(side: Side) {
  return task(async () => {
    const model = await api.reverseEngineer(plain(entities.value.filter((item) => item.schema === side.live)))
    assignModel(side, model)
  })
}
function copy() {
  return task(async () => {
    await navigator.clipboard.writeText(JSON.stringify(differences.value, null, 2))
    studio.notify('Schema differences copied')
  })
}
onMounted(() => {
  if (!connected) return
  void task(async () => {
    entities.value = await api.modelObjects()
    for (const side of sides.value) side.live = liveSchemas.value[0] || ''
  })
})
</script>

<template>
  <Modal title="Compare SQL schemas" wide @close="$emit('close')">
    <div class="dialog-body native-editor">
      <div class="schema-compare-inputs">
        <section v-for="side in sides" :key="side.label" class="native-query">
          <strong>{{ side.label }}</strong>
          <div class="native-actions">
            <button :disabled="busy" @click="open(side)"><Icon name="folder_open" />Open model…</button>
            <select
              v-if="liveSchemas.length"
              v-model="side.live"
              :aria-label="side.label + ' live schema'"
              :disabled="busy"
            >
              <option v-for="name in liveSchemas" :key="name" :value="name">
                {{ name || 'Default schema' }}
              </option>
            </select>
            <button v-if="liveSchemas.length" :disabled="busy" @click="capture(side)">Capture live</button>
          </div>
          <template v-if="side.model">
            <span>{{ side.model.name }} · {{ side.model.engine }}</span>
            <label
              >Schema
              <select v-model="side.schema" :aria-label="side.label + ' schema'">
                <option
                  v-for="name in schemaNames(side.model.objects.map((item) => item.entity))"
                  :key="name"
                  :value="name"
                >
                  {{ name || 'Default schema' }}
                </option>
              </select>
            </label>
          </template>
        </section>
      </div>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <p v-if="differentEngines" role="status">Choose two snapshots from the same database engine.</p>
      <p v-if="!differences && !differentEngines" class="muted">
        Choose a baseline and target to compare their tables and views.
      </p>
      <template v-if="differences">
        <div class="native-actions">
          <strong>{{ summary }}</strong
          ><span class="spacer"></span>
          <button :disabled="busy || !differences.length" @click="copy">
            <Icon name="content_copy" />Copy differences
          </button>
        </div>
        <p v-if="!differences.length">No differences in the available schema metadata.</p>
        <details
          v-for="(item, index) in differences"
          :key="index"
          :open="item.type !== 'Changed'"
          class="schema-difference"
        >
          <summary>{{ item.type }} · {{ item.entity.kind }} {{ item.entity.name }}</summary>
          <div v-for="group in item.groups" :key="group.name">
            <strong>{{ group.name }}</strong>
            <div class="schema-compare-inputs">
              <div>
                <small>Baseline</small>
                <pre>{{ JSON.stringify(group.before, null, 2) }}</pre>
              </div>
              <div>
                <small>Target</small>
                <pre>{{ JSON.stringify(group.after, null, 2) }}</pre>
              </div>
            </div>
          </div>
          <p v-if="!item.groups.length">{{ item.entity.schema }}.{{ item.entity.name }}</p>
        </details>
      </template>
    </div>
  </Modal>
</template>
