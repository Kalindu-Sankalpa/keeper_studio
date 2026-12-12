<script setup lang="ts">
import { sqlEngine } from '../../shared/types'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { basicSetup, EditorView } from 'codemirror'
import { Compartment, EditorState, StateField } from '@codemirror/state'
import { Decoration } from '@codemirror/view'
import { MySQL, PostgreSQL, SQLite, sql } from '@codemirror/lang-sql'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { keeperCompletion } from '../sqlCompletion'
import { useStudio } from '../store'
const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()
const studio = useStudio(),
  host = ref<HTMLDivElement>(),
  language = new Compartment()
let editor: EditorView | undefined
const extension = computed(() => {
  const engine = sqlEngine(studio.config?.engine)
  const dialect = { mysql: MySQL, postgres: PostgreSQL, sqlite: SQLite }[engine]
  const schema =
    studio.completionSchema ||
    (engine === 'mysql' ? studio.config?.database || '' : engine === 'postgres' ? 'public' : 'main')
  return [
    sql({ dialect, upperCaseKeywords: true }),
    dialect.language.data.of({
      autocomplete: keeperCompletion(engine, dialect, studio.completionTables, studio.databases, schema),
    }),
  ]
})
const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword], color: 'var(--code-keyword)', fontWeight: '650' },
    { tag: [tags.string, tags.special(tags.string)], color: 'var(--code-string)' },
    { tag: [tags.number, tags.bool, tags.null], color: 'var(--code-number)' },
    { tag: tags.comment, color: 'var(--code-comment)', fontStyle: 'italic' },
    { tag: [tags.name, tags.typeName], color: 'var(--code-name)' },
  ]),
)
// Paint only the selected characters, including the secondary ranges from multi-cursor editing.
// CodeMirror still draws the carets and suppresses Chromium's native selection.
const selected = Decoration.mark({ class: 'cm-keeper-selected' })
function selectedRanges(state: EditorState) {
  return Decoration.set(
    state.selection.ranges.filter((range) => !range.empty).map(({ from, to }) => selected.range(from, to)),
  )
}
const selections = StateField.define({
  create: selectedRanges,
  update: (previous, transaction) =>
    transaction.selection || transaction.docChanged ? selectedRanges(transaction.state) : previous,
  provide: (field) => EditorView.decorations.from(field),
})
const editorTheme = EditorView.theme({
  '&.cm-editor .cm-selectionLayer': { visibility: 'hidden' },
  '&.cm-editor .cm-keeper-selected': {
    backgroundColor: 'var(--code-selection-inactive)',
  },
  '&.cm-editor.cm-focused .cm-keeper-selected': {
    backgroundColor: 'var(--code-selection)',
  },
  '&.cm-editor .cm-selectionMatch': {
    outline: '1px solid var(--outline)',
    backgroundColor: 'transparent',
  },
  '&.cm-editor .cm-activeLine, &.cm-editor .cm-activeLineGutter': {
    backgroundColor: 'var(--surface-high)',
  },
  '&.cm-editor .cm-cursor, &.cm-editor .cm-dropCursor': {
    borderLeftColor: 'var(--on-surface)',
  },
  '&.cm-editor .cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--secondary-container)',
    color: 'var(--on-secondary-container)',
  },
  '@media (forced-colors: active)': {
    '&.cm-editor .cm-keeper-selected, &.cm-editor.cm-focused .cm-keeper-selected': {
      forcedColorAdjust: 'none',
      backgroundColor: 'Highlight',
      color: 'HighlightText',
      '& *': { forcedColorAdjust: 'none', color: 'HighlightText' },
    },
  },
})
onMounted(() => {
  editor = new EditorView({
    parent: host.value,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        basicSetup,
        highlighting,
        selections,
        editorTheme,
        language.of(extension.value),
        EditorView.contentAttributes.of({ 'aria-label': 'SQL editor' }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit('update:modelValue', update.state.doc.toString())
        }),
      ],
    }),
  })
})
watch(extension, (ext) => editor?.dispatch({ effects: language.reconfigure(ext) }))
watch(
  () => props.modelValue,
  (text) => {
    if (editor && editor.state.doc.toString() !== text)
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } })
  },
)
onBeforeUnmount(() => {
  editor?.destroy()
})
defineExpose({
  selection: () =>
    editor?.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to) || '',
  cursor: () => editor?.state.selection.main.head || 0,
  focus: () => editor?.focus(),
})
</script>
<template><div class="sql-editor" ref="host"></div></template>
