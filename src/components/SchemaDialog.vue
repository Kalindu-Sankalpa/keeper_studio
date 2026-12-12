<script setup lang="ts">
import { computed, ref } from 'vue'
import { sqlEngine, type Entity } from '../../shared/types'
import type { Structure } from '../../shared/api'
import {
  addColumn,
  addRelation,
  createIndex,
  createTable,
  dropColumn,
  dropIndex,
  dropRelation,
  newColumn,
  renameColumn,
  renameTable,
} from '../../shared/schema'
import { statements, tableName } from '../../shared/sql'
import { api, useStudio } from '../store'
import Modal from './Modal.vue'

const props = defineProps<{ entity?: Entity; structure?: Structure; action?: string; objectName?: string }>()
const emit = defineEmits<{ close: []; applied: [] }>()
const studio = useStudio()
const engine = computed(() => sqlEngine(studio.config?.engine))
const operation = computed(() => props.action || 'Create table')
const schema = ref(
  props.entity?.schema ||
    { sqlite: 'main', postgres: 'public', mysql: studio.config!.database }[engine.value],
)
const name = ref('')
const viewQuery = ref('')
const columns = ref(
  operation.value === 'Create table'
    ? [{ ...newColumn(), name: 'id', type: 'INTEGER', primary: true, identity: true }]
    : [newColumn()],
)
const selected = ref<string[]>([])
const unique = ref(false)
const tableChoices = computed(() => studio.entities.filter((entity) => entity.kind === 'table'))
const targetIndex = ref(-1)
const foreignColumns = ref<Record<string, string>>({})
const error = ref('')
const busy = ref(false)
const ddl = computed(() => {
  try {
    const entity = props.entity || { schema: schema.value.trim(), name: name.value.trim(), kind: 'table' }
    const object = props.objectName || ''
    switch (operation.value) {
      case 'Create table':
        return createTable(engine.value, entity, columns.value)
      case 'Create view': {
        const parts = statements(viewQuery.value, engine.value)
        return parts.length === 1
          ? 'CREATE VIEW ' + tableName(engine.value, entity) + ' AS\n' + parts[0].sql
          : ''
      }
      case 'Add column':
        return addColumn(engine.value, entity, columns.value[0])
      case 'Rename table':
        return renameTable(engine.value, entity, name.value)
      case 'Rename column':
        return renameColumn(engine.value, entity, object, name.value)
      case 'Drop column':
        return dropColumn(engine.value, entity, object)
      case 'Create index':
        return createIndex(engine.value, entity, name.value, selected.value, unique.value)
      case 'Drop index':
        return dropIndex(engine.value, entity, object)
      case 'Create foreign key': {
        const target = tableChoices.value[targetIndex.value]
        if (!target) return ''
        return addRelation(
          engine.value,
          entity,
          name.value,
          selected.value,
          target,
          selected.value.map((field) => foreignColumns.value[field] || ''),
        )
      }
      case 'Drop foreign key':
        return dropRelation(engine.value, entity, object)
      case 'Drop trigger':
        return (
          'DROP TRIGGER ' +
          tableName(engine.value, { ...entity, name: object }) +
          (engine.value === 'postgres' ? ' ON ' + tableName(engine.value, entity) : '')
        )
      case 'Drop object':
        return 'DROP ' + (entity.kind === 'view' ? 'VIEW' : 'TABLE') + ' ' + tableName(engine.value, entity)
      default:
        throw Error('Unknown schema operation')
    }
  } catch {
    return ''
  }
})
const targetColumns = computed(() => {
  const target = tableChoices.value[targetIndex.value]
  return target ? studio.columns[target.schema + '.' + target.name] || [] : []
})
const destructive = computed(() => operation.value.startsWith('Drop'))
function openSql() {
  if (!ddl.value) return
  studio.query(ddl.value + ';', operation.value)
  emit('close')
}
async function apply() {
  if (!ddl.value || busy.value) return
  if (destructive.value && !confirm('Apply this schema change? The selected object will be removed.')) return
  const sql = ddl.value
  busy.value = true
  error.value = ''
  try {
    const outcome = await api.query([{ sql, params: [] }], sql, 'schema-editor')
    if (outcome.error) throw Error(outcome.error)
    await studio.loadEntities().catch(studio.report)
    studio.notify(operation.value + ' completed')
    emit('applied')
    emit('close')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal :title="operation" wide @close="!busy && emit('close')">
    <form class="dialog-body" @submit.prevent="apply">
      <div v-if="operation === 'Create table' || operation === 'Create view'" class="schema-columns">
        <label>Schema<input v-model="schema" :readonly="engine === 'sqlite'" /></label>
        <label
          >{{ operation === 'Create view' ? 'View name' : 'Table name' }}<input v-model="name" required
        /></label>
      </div>
      <label
        v-else-if="
          ['Rename table', 'Rename column', 'Create index', 'Create foreign key'].includes(operation)
        "
      >
        {{ operation.startsWith('Rename') ? 'New name' : 'Name' }}<input v-model="name" required />
      </label>
      <label v-if="operation === 'Create view'"
        >View query<textarea v-model="viewQuery" rows="6" required></textarea>
      </label>
      <template v-if="operation === 'Create table' || operation === 'Add column'">
        <fieldset v-for="(column, index) in columns" :key="index" class="schema-column">
          <legend>Column {{ index + 1 }}</legend>
          <div class="schema-columns">
            <label>Column name<input v-model="column.name" required /></label>
            <label>Data type<input v-model="column.type" required /></label>
            <label
              >Default SQL expression<input v-model="column.defaultSql" :disabled="column.identity"
            /></label>
          </div>
          <div class="schema-controls">
            <label class="check"><input v-model="column.required" type="checkbox" /> Required</label>
            <template v-if="operation === 'Create table'">
              <label class="check"><input v-model="column.primary" type="checkbox" /> Primary key</label>
              <label class="check"><input v-model="column.identity" type="checkbox" /> Auto-number</label>
              <button type="button" :disabled="columns.length === 1" @click="columns.splice(index, 1)">
                Remove column
              </button>
            </template>
          </div>
        </fieldset>
        <button v-if="operation === 'Create table'" type="button" @click="columns.push(newColumn())">
          Add another column
        </button>
      </template>
      <template v-if="operation === 'Create index' || operation === 'Create foreign key'">
        <div class="schema-controls">
          <label v-for="column in structure?.columns" :key="column.name" class="check">
            <input v-model="selected" type="checkbox" :value="column.name" />{{ column.name }}
          </label>
        </div>
        <label v-if="operation === 'Create index'" class="check"
          ><input v-model="unique" type="checkbox" /> Unique index</label
        >
        <template v-else>
          <label
            >Referenced table<select v-model.number="targetIndex">
              <option :value="-1">Select a table</option>
              <option v-for="(target, index) in tableChoices" :key="index" :value="index">
                {{ target.schema }}.{{ target.name }}
              </option>
            </select></label
          >
          <label v-for="field in selected" :key="field"
            >Reference for {{ field
            }}<select v-model="foreignColumns[field]">
              <option value="">Select a column</option>
              <option v-for="column in targetColumns" :key="column.name">{{ column.name }}</option>
            </select></label
          >
        </template>
      </template>
      <pre v-if="ddl">{{ ddl }};</pre>
      <div v-else class="muted">Complete the schema options to preview SQL.</div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <footer class="actions">
        <button type="button" :disabled="!ddl || busy" @click="openSql">Open in SQL editor</button>
        <button class="primary" :disabled="!ddl || busy">
          {{ busy ? 'Applying…' : 'Apply schema change' }}
        </button>
      </footer>
    </form>
  </Modal>
</template>
