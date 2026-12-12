<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { Entity } from '../../shared/types'
import { modelKey, type SchemaModel } from '../../shared/model'
import { api, plain, useStudio } from '../store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const emit = defineEmits<{ close: []; model: [SchemaModel] }>()
const studio = useStudio()
const objects = ref<Entity[]>([])
const selected = ref<string[]>([])
const search = ref('')
const schema = ref('')
const busy = ref(true)
const error = ref('')
const schemas = computed(() => [...new Set(objects.value.map((object) => object.schema))])
const visible = computed(() =>
  objects.value.filter(
    (object) =>
      (!schema.value || object.schema === schema.value) &&
      (object.schema + '.' + object.name).toLowerCase().includes(search.value.toLowerCase()),
  ),
)
const allVisibleSelected = computed(
  () => !!visible.value.length && visible.value.every((object) => selected.value.includes(modelKey(object))),
)

function toggleVisible() {
  const keys = new Set(visible.value.map(modelKey))
  selected.value = allVisibleSelected.value
    ? selected.value.filter((key) => !keys.has(key))
    : [...new Set([...selected.value, ...keys])]
}
async function execute() {
  busy.value = true
  error.value = ''
  try {
    const keys = new Set(selected.value)
    emit(
      'model',
      await api.reverseEngineer(plain(objects.value.filter((object) => keys.has(modelKey(object))))),
    )
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}
onMounted(async () => {
  try {
    objects.value = await api.modelObjects()
    const current = studio.completionSchema
    schema.value = current && schemas.value.includes(current) ? current : ''
    selected.value = visible.value.map(modelKey)
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
})
</script>

<template>
  <Modal title="Reverse engineer database" wide @close="!busy && emit('close')">
    <form class="dialog-body" @submit.prevent="execute">
      <div class="schema-columns">
        <label
          >Schema<select v-model="schema">
            <option value="">All schemas</option>
            <option v-for="name in schemas" :key="name">{{ name }}</option>
          </select></label
        >
        <label>Filter objects<input v-model="search" placeholder="Table or view name" /></label>
      </div>
      <label class="check"
        ><input
          type="checkbox"
          :checked="allVisibleSelected"
          :disabled="busy || !visible.length"
          @change="toggleVisible"
        />
        Select visible objects</label
      >
      <div class="reverse-objects" v-scroll-edges>
        <label v-for="object in visible" :key="modelKey(object)" class="check">
          <input type="checkbox" v-model="selected" :value="modelKey(object)" :disabled="busy" />
          <Icon :name="object.kind === 'view' ? 'visibility' : 'table_chart'" />
          <span>{{ object.schema }}.{{ object.name }}</span>
          <small>{{ object.kind }}</small>
        </label>
        <p v-if="!visible.length && !busy" class="muted">No matching tables or views.</p>
      </div>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <footer class="actions">
        <small>{{ selected.length }} selected</small>
        <button type="button" :disabled="busy" @click="emit('close')">Cancel</button>
        <button class="primary" :disabled="busy || !selected.length">
          <Icon name="account_tree" />{{ busy ? 'Reading schema…' : 'Build model' }}
        </button>
      </footer>
    </form>
  </Modal>
</template>
