<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { Entity, ForeignKeyLink } from '../../shared/types'
import { modelSql, tableKey, type Position, type SchemaModel } from '../../shared/model'
import { api, display, plain, useStudio } from '../store'
import Modal from './Modal.vue'
import Icon from './Icon.vue'

const props = defineProps<{ model?: SchemaModel }>()
const emit = defineEmits<{ close: [] }>()
const studio = useStudio()
const relations = ref<ForeignKeyLink[]>(props.model?.relationships || [])
const positions = ref<Record<string, Position>>({ ...props.model?.positions })
const shown = ref<Entity>()
const canvas = ref<HTMLCanvasElement>()
const schema = ref('')
const search = ref('')
const zoom = ref(100)
const loading = ref(!props.model)
const error = ref('')
const label = (entity: Entity) => [entity.schema, entity.name].filter(Boolean).join('.')
const tables = computed(
  () =>
    props.model?.objects.map((item) => item.entity) ||
    studio.entities.filter((entity) => entity.kind === 'table'),
)
const objects = computed(
  () => new Map(props.model?.objects.map((item) => [tableKey(item.entity), item]) || []),
)
const inspected = computed(() => (shown.value ? objects.value.get(tableKey(shown.value)) : undefined))
const metadata = computed(() => {
  const item = inspected.value
  return item
    ? ([
        ['Columns', item.columns],
        ['Indexes', item.indexes],
        ['Constraints', item.constraints],
        ['Triggers', item.triggers],
      ] as const)
    : []
})
const schemas = computed(() => [...new Set(tables.value.map((table) => table.schema))].filter(Boolean))
const matches = computed(() =>
  tables.value.filter(
    (table) =>
      (!schema.value || table.schema === schema.value) &&
      label(table).toLowerCase().includes(search.value.toLowerCase()),
  ),
)
const links = computed(() => {
  const displayed = new Set(matches.value.slice(0, 75).map(tableKey))
  return relations.value.filter(
    (relation) => displayed.has(tableKey(relation.from)) || displayed.has(tableKey(relation.to)),
  )
})
const nodes = computed(() => {
  const all = new Map(matches.value.slice(0, 75).map((table) => [tableKey(table), table]))
  for (const link of links.value) {
    if (all.size >= 100) break
    all.set(tableKey(link.from), link.from)
    all.set(tableKey(link.to), link.to)
  }
  return [...all.values()]
})
const spacing = { column: 261, row: 164, width: 213, height: 113, padding: 25 }
const maximumPosition = 4500
const canOpenSql = computed(() => !!props.model && studio.config?.engine === props.model.engine)
const arrangement = computed(() => {
  const { column, row, padding } = spacing
  const count = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(nodes.value.length))))
  return new Map(
    nodes.value.map((table, index) => {
      const key = tableKey(table)
      const saved = positions.value[key]
      return [
        key,
        saved
          ? { x: Math.min(maximumPosition, saved.x), y: Math.min(maximumPosition, saved.y) }
          : { x: padding + (index % count) * column, y: padding + Math.floor(index / count) * row },
      ]
    }),
  )
})

function draw() {
  const element = canvas.value
  if (!element) return
  const { width, height, padding } = spacing
  const layout = [...arrangement.value.values()]
  element.width = Math.max(425, ...layout.map(({ x }) => x + width + padding))
  element.height = Math.max(210, ...layout.map(({ y }) => y + height + padding))
  const ctx = element.getContext('2d')!
  const tokens = getComputedStyle(document.documentElement)
  const color = (name: string) => tokens.getPropertyValue(name).trim()
  ctx.fillStyle = color('--surface')
  ctx.fillRect(0, 0, element.width, element.height)
  ctx.fillStyle = color('--outline-variant')
  for (let y = 12; y < element.height; y += 18) {
    for (let x = 12; x < element.width; x += 18) ctx.fillRect(x, y, 1, 1)
  }
  ctx.lineWidth = 1.5
  ctx.strokeStyle = color('--tertiary')
  for (const relation of links.value) {
    const from = arrangement.value.get(tableKey(relation.from))
    const to = arrangement.value.get(tableKey(relation.to))
    if (!from || !to) continue
    const dx = to.x - from.x
    const dy = to.y - from.y
    const sameCard = tableKey(relation.from) === tableKey(relation.to)
    ctx.beginPath()
    if (sameCard) {
      const edge = from.x + width
      ctx.moveTo(edge, from.y + 35)
      ctx.bezierCurveTo(edge + 36, from.y + 25, edge + 36, from.y + 91, edge, from.y + 76)
    } else if (Math.abs(dx) >= Math.abs(dy)) {
      const direction = dx >= 0 ? 1 : -1
      const start = from.x + (direction > 0 ? width : 0)
      const end = to.x + (direction > 0 ? 0 : width)
      const bend = direction * Math.max(12, Math.abs(end - start) * 0.45)
      ctx.moveTo(start, from.y + 43)
      ctx.bezierCurveTo(start + bend, from.y + 43, end - bend, to.y + 72, end, to.y + 72)
    } else {
      const direction = dy >= 0 ? 1 : -1
      const start = from.y + (direction > 0 ? height : 0)
      const end = to.y + (direction > 0 ? 0 : height)
      const bend = direction * Math.max(12, Math.abs(end - start) * 0.45)
      ctx.moveTo(from.x + width * 0.4, start)
      ctx.bezierCurveTo(
        from.x + width * 0.4,
        start + bend,
        to.x + width * 0.6,
        end - bend,
        to.x + width * 0.6,
        end,
      )
    }
    ctx.stroke()
  }
  for (const table of nodes.value) {
    const key = tableKey(table)
    const { x, y } = arrangement.value.get(key)!
    const active = shown.value && tableKey(shown.value) === key
    ctx.beginPath()
    ctx.roundRect(x, y, width, height, 11)
    ctx.fillStyle = color(active ? '--secondary-container' : '--surface-container')
    ctx.fill()
    ctx.strokeStyle = color(active ? '--tertiary' : '--outline-variant')
    ctx.stroke()
    ctx.fillStyle = color('--on-surface')
    ctx.font = 'bold 13px "DM Sans", system-ui'
    ctx.fillText(label(table), x + 10, y + 22, width - 20)
    ctx.fillStyle = color('--on-surface-variant')
    ctx.font = '11px ui-monospace, monospace'
    const columns = objects.value.get(key)?.columns || studio.columns[table.schema + '.' + table.name] || []
    for (const [index, item] of columns.slice(0, 3).entries()) {
      ctx.fillText(
        (item.pk ? 'PK  ' : '    ') + item.name + (item.type ? '  ' + item.type : ''),
        x + 10,
        y + 43 + index * 16,
        width - 20,
      )
    }
    if (columns.length > 3) ctx.fillText('+' + (columns.length - 3) + ' columns', x + 10, y + 98)
  }
}
watch([nodes, links, arrangement, shown, () => studio.effectiveTheme], draw, { flush: 'post' })
onMounted(async () => {
  if (props.model) {
    draw()
    return
  }
  try {
    relations.value = await api.relationships()
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    loading.value = false
    await nextTick()
    draw()
  }
})
async function savePng() {
  const element = canvas.value
  if (!element) return
  try {
    const image = await new Promise<Blob | null>((resolve) => element.toBlob(resolve, 'image/png'))
    if (image && (await api.saveDiagram(new Uint8Array(await image.arrayBuffer()))))
      studio.notify('Diagram saved')
  } catch (cause) {
    error.value = (cause as Error).message
  }
}
function open(table: Entity) {
  if (!tables.value.some((candidate) => tableKey(candidate) === tableKey(table))) return
  if (props.model) {
    shown.value = table
    return
  }
  studio.table(table)
  emit('close')
}

let drag: { id: number; entity: Entity; dx: number; dy: number } | undefined
function pointerPosition(event: PointerEvent) {
  const element = canvas.value!
  const box = element.getBoundingClientRect()
  return {
    x: ((event.clientX - box.x) * element.width) / box.width,
    y: ((event.clientY - box.y) * element.height) / box.height,
  }
}
function startDrag(event: PointerEvent) {
  if (!props.model || !canvas.value || event.button !== 0) return
  const pointer = pointerPosition(event)
  const entity = [...nodes.value].reverse().find((candidate) => {
    const position = arrangement.value.get(tableKey(candidate))!
    return (
      pointer.x >= position.x &&
      pointer.x <= position.x + spacing.width &&
      pointer.y >= position.y &&
      pointer.y <= position.y + spacing.height
    )
  })
  if (!entity) return
  const position = arrangement.value.get(tableKey(entity))!
  drag = { id: event.pointerId, entity, dx: pointer.x - position.x, dy: pointer.y - position.y }
  shown.value = entity
  canvas.value.setPointerCapture(event.pointerId)
}
function moveDrag(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return
  const pointer = pointerPosition(event)
  positions.value[tableKey(drag.entity)] = {
    x: Math.min(maximumPosition, Math.max(0, pointer.x - drag.dx)),
    y: Math.min(maximumPosition, Math.max(0, pointer.y - drag.dy)),
  }
}
function endDrag(event: PointerEvent) {
  if (drag?.id === event.pointerId) drag = undefined
}
async function saveModel(kind: 'model' | 'sql') {
  if (!props.model) return
  error.value = ''
  try {
    if (await api.saveModel(plain({ ...props.model, positions: positions.value }), kind)) {
      studio.notify(kind === 'model' ? 'Schema model saved' : 'CREATE statements exported')
    }
  } catch (cause) {
    error.value = (cause as Error).message
  }
}
function openModelSql() {
  if (!props.model || !canOpenSql.value) return
  try {
    studio.query(modelSql(props.model), props.model.name + ' DDL')
    emit('close')
  } catch (cause) {
    error.value = (cause as Error).message
  }
}
</script>

<template>
  <Modal
    :title="model ? model.name + ' · Schema model' : 'Entity relationships'"
    :class="{ 'model-dialog': model }"
    wide
    @close="emit('close')"
  >
    <div class="dialog-body">
      <div class="schema-controls model-toolbar">
        <select v-model="schema" aria-label="Diagram schema">
          <option value="">All schemas</option>
          <option v-for="name in schemas" :key="name">{{ name }}</option>
        </select>
        <input v-model="search" aria-label="Filter diagram tables" placeholder="Filter diagram…" />
        <label>Zoom <input v-model.number="zoom" type="range" min="50" max="150" step="10" /></label>
        <button :disabled="loading || !nodes.length" @click="savePng">
          <Icon name="download" />Save PNG
        </button>
        <template v-if="model">
          <button @click="positions = {}">Reset layout</button>
          <button @click="saveModel('sql')">Export SQL</button>
          <button v-if="canOpenSql" @click="openModelSql">Open SQL editor</button>
          <button class="primary" @click="saveModel('model')"><Icon name="save" />Save model</button>
        </template>
      </div>
      <p v-if="matches.length > 75" class="muted">
        Showing the first 75 matching objects and related tables. Filter to narrow the diagram.
      </p>
      <small v-if="model"
        >{{ model.objects.length }} schema objects · Drag a card to arrange the diagram.</small
      >
      <details v-if="model?.warnings.length">
        <summary>Import notes ({{ model.warnings.length }})</summary>
        <p v-for="note in model.warnings" :key="note">{{ note }}</p>
      </details>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="loading" class="muted">Loading foreign keys…</p>
      <div v-else class="diagram-canvas" v-scroll-edges :style="{ zoom: zoom / 100 }">
        <canvas
          ref="canvas"
          aria-label="Entity relationship diagram"
          role="img"
          :class="{ 'movable-diagram': model }"
          @pointerdown="startDrag"
          @pointermove="moveDrag"
          @pointerup="endDrag"
          @pointercancel="endDrag"
        ></canvas>
      </div>
      <div v-if="model" class="model-inspector">
        <label
          >Inspect schema object<select
            :value="shown ? tableKey(shown) : ''"
            @change="
              shown = tables.find((table) => tableKey(table) === ($event.target as HTMLSelectElement).value)
            "
          >
            <option value="">Choose a table or view</option>
            <option v-for="table in tables" :key="tableKey(table)" :value="tableKey(table)">
              {{ label(table) }}
            </option>
          </select></label
        >
        <details
          v-for="[title, rows] in metadata"
          v-show="rows.length"
          :key="title"
          :open="title === 'Columns'"
        >
          <summary>{{ title }} ({{ rows.length }})</summary>
          <table v-if="rows.length">
            <thead>
              <tr>
                <th v-for="field in Object.keys(rows[0])" :key="field">{{ field.replaceAll('_', ' ') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in rows" :key="index">
                <td v-for="field in Object.keys(rows[0])" :key="field">{{ display(row[field]) }}</td>
              </tr>
            </tbody>
          </table>
        </details>
        <details v-if="inspected?.definitions.length">
          <summary>CREATE statements</summary>
          <pre v-for="sql in inspected.definitions" :key="sql">{{ sql }}</pre>
        </details>
      </div>
      <details v-if="links.length">
        <summary>Foreign keys ({{ links.length }})</summary>
        <div v-for="(link, index) in links" :key="index" class="schema-controls">
          <button @click="open(link.from)">{{ label(link.from) }}.{{ link.fromColumn }}</button>
          <Icon name="arrow_forward" />
          <button @click="open(link.to)">{{ label(link.to) }}.{{ link.toColumn }}</button>
        </div>
      </details>
    </div>
  </Modal>
</template>
