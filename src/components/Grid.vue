<script setup lang="ts">
import { TabulatorFull as Tabulator, type CellComponent, type ColumnDefinition } from 'tabulator-tables'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { display } from '../store'
import { icons } from '../icons'
import type { Row } from '../../shared/types'
const props = defineProps<{
  columns: string[]
  rows: Row[]
  rowKeys?: string[]
  edit?: string[]
  types?: Record<string, string>
  dirty?: Record<string, Row>
  selectable?: boolean
  sort?: boolean
  sortField?: string
  sortDesc?: boolean
  localSort?: boolean
}>()
const emit = defineEmits<{
  change: [string, string, any]
  inspect: [Row]
  select: [string[]]
  sort: [string]
  cell: [string, string, any]
}>()
const host = ref<HTMLDivElement>()
let grid: Tabulator | undefined,
  built = false,
  last: CellComponent | undefined
function original(data: Row): Row {
  return Object.fromEntries(props.columns.map((name, index) => [name, data['c' + index]]))
}
function render() {
  if (!built || !grid) return
  last = undefined
  const columns: ColumnDefinition[] = [
    {
      title: '',
      formatter: 'rownum',
      width: 47,
      headerSort: false,
      frozen: true,
      hozAlign: 'right',
      cssClass: 'row-number',
    },
  ]
  if (props.selectable)
    columns.push({ title: '', formatter: 'rowSelection', width: 36, headerSort: false, frozen: true })
  props.columns.forEach((name, index) => {
    columns.push({
      title: name,
      titleFormatter: () => {
        const title = document.createElement('span')
        title.className = 'column-title'
        title.textContent = name
        if (name === props.sortField) {
          const order = document.createElement('span')
          order.className = 'symbol column-order' + (props.sortDesc ? ' descending' : '')
          order.setAttribute('aria-label', props.sortDesc ? 'Descending' : 'Ascending')
          order.textContent = icons.expand_more
          title.append(order)
        }
        return title
      },
      field: 'c' + index,
      headerSort: !!props.localSort,
      minWidth: 116,
      headerClick: () => {
        if (props.sort) emit('sort', name)
      },
      tooltip: (_event, cell) => {
        const node = document.createElement('span')
        node.textContent = display(cell.getValue())
        return node
      },
      editor: props.edit?.includes(name) ? 'input' : undefined,
      formatter: (cell) => {
        const node = document.createElement('span'),
          value = cell.getValue(),
          key = cell.getData().key
        node.textContent = display(value)
        if (value == null) node.className = 'null-value'
        cell.getElement().classList.toggle('edited', Object.hasOwn(props.dirty?.[key] || {}, name))
        cell.getElement().tabIndex = 0
        return node
      },
    })
  })
  grid.setColumns(columns)
  void grid.replaceData(
    props.rows.map((row, index) => ({
      key: props.rowKeys?.[index] ?? String(index),
      ...Object.fromEntries(props.columns.map((name, col) => ['c' + col, row[name]])),
    })),
  )
}
function keyboard(e: KeyboardEvent) {
  if (!last || e.target instanceof HTMLInputElement) return
  const name = props.columns[Number(last.getField().slice(1))]
  if (e.key === 'Enter' && props.edit?.includes(name)) {
    last.edit()
    e.preventDefault()
  }
  if (e.key.toLowerCase() === 'n' && e.ctrlKey && e.shiftKey && props.edit?.includes(name)) {
    emit('change', last.getData().key, name, null)
    e.preventDefault()
  }
  if (e.key.toLowerCase() === 'c' && e.ctrlKey && !window.getSelection()?.toString()) {
    void navigator.clipboard.writeText(display(last.getValue()))
    e.preventDefault()
  }
  if (e.key.startsWith('Arrow')) {
    const next = last.getRow().getNextRow(),
      previous = last.getRow().getPrevRow()
    const cell =
      e.key === 'ArrowRight'
        ? last.getRow().getCells()[last.getRow().getCells().indexOf(last) + 1]
        : e.key === 'ArrowLeft'
          ? last.getRow().getCells()[last.getRow().getCells().indexOf(last) - 1]
          : e.key === 'ArrowDown'
            ? next && next.getCell(last.getField())
            : previous && previous.getCell(last.getField())
    if (cell && cell.getField()?.startsWith('c')) {
      last = cell
      cell.getElement().focus()
      emit('cell', cell.getData().key, props.columns[Number(cell.getField().slice(1))], cell.getValue())
      e.preventDefault()
    }
  }
}
onMounted(() => {
  grid = new Tabulator(host.value!, {
    height: '100%',
    index: 'key',
    layout: 'fitDataStretch',
    rowHeight: 33,
    placeholder: 'No rows to display',
    editTriggerEvent: 'dblclick',
    renderVertical: 'virtual',
    renderHorizontal: 'virtual',
    selectableRows: props.selectable || false,
  })
  grid.on('tableBuilt', () => {
    built = true
    render()
  })
  grid.on('cellEdited', (cell) => {
    const name = props.columns[Number(cell.getField().slice(1))],
      text = cell.getValue(),
      type = props.types?.[name] || ''
    let value: any = text
    if (
      /int|real|double|float|numeric|decimal/i.test(type) &&
      typeof text === 'string' &&
      text.trim() !== '' &&
      Number.isFinite(Number(text))
    )
      value =
        /decimal|numeric/i.test(type) || (/int/i.test(type) && !Number.isSafeInteger(Number(text)))
          ? text
          : Number(text)
    if (/bool/i.test(type) && /^(true|false|1|0)$/i.test(String(text)))
      value = /^(true|1)$/i.test(String(text))
    emit('change', cell.getData().key, name, value)
  })
  grid.on('cellClick', (_e, cell) => {
    if (cell.getField()?.startsWith('c')) {
      last = cell
      cell.getElement().focus()
      emit('cell', cell.getData().key, props.columns[Number(cell.getField().slice(1))], cell.getValue())
    }
  })
  grid.on('rowContext', (_e, row) => {
    _e.preventDefault()
    emit('inspect', original(row.getData()))
  })
  grid.on('rowSelectionChanged', (rows) =>
    emit(
      'select',
      rows.map((row) => row.key),
    ),
  )
})
watch(
  () => [props.columns, props.rows, props.rowKeys, props.edit, props.dirty, props.sortField, props.sortDesc],
  render,
)
onBeforeUnmount(() => {
  grid?.destroy()
})
</script>
<template><div class="grid" ref="host" @keydown="keyboard"></div></template>
