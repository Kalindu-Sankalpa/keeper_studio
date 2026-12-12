<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { paneMinimum, splitMinimum, type SplitAxis } from '../workspace'

const props = defineProps<{ axis: SplitAxis; modelValue: number }>()
const emit = defineEmits<{ 'update:modelValue': [number] }>()
const handle = ref<HTMLElement>()
const minimum = ref(splitMinimum)
let observer: ResizeObserver | undefined
const drag = ref<{ pointer: number; offset: number }>()

function dimension(element: HTMLElement) {
  return props.axis === 'x' ? element.clientWidth : element.clientHeight
}

function available() {
  const divider = handle.value
  return divider?.parentElement ? dimension(divider.parentElement) - dimension(divider) : 0
}

function measure() {
  const space = available()
  if (space > 0)
    minimum.value = Math.max(splitMinimum, Math.min(44, Math.ceil((paneMinimum[props.axis] * 100) / space)))
}

function setShare(value: number) {
  emit('update:modelValue', Math.min(100 - minimum.value, Math.max(minimum.value, Math.round(value))))
}

function coordinate(event: PointerEvent) {
  return props.axis === 'x' ? event.clientX : event.clientY
}

function start(event: PointerEvent) {
  if (event.button !== 0 || !handle.value) return
  measure()
  const box = handle.value.getBoundingClientRect()
  drag.value = {
    pointer: event.pointerId,
    offset: coordinate(event) - (props.axis === 'x' ? box.left : box.top),
  }
  handle.value.focus({ preventScroll: true })
  handle.value.setPointerCapture(event.pointerId)
}

function move(event: PointerEvent) {
  if (event.pointerId !== drag.value?.pointer || !handle.value?.parentElement) return
  const space = available()
  if (space <= 0) return
  const box = handle.value.parentElement.getBoundingClientRect()
  const start = props.axis === 'x' ? box.left : box.top
  setShare(((coordinate(event) - start - drag.value.offset) * 100) / space)
}

function stop(event: PointerEvent) {
  if (event.pointerId === drag.value?.pointer) drag.value = undefined
}

function keyboard(event: KeyboardEvent) {
  const before = props.axis === 'x' ? 'ArrowLeft' : 'ArrowUp'
  const after = props.axis === 'x' ? 'ArrowRight' : 'ArrowDown'
  const step = event.shiftKey ? 10 : 3
  const current = Math.min(100 - minimum.value, Math.max(minimum.value, props.modelValue))
  if (event.key === before) setShare(current - step)
  else if (event.key === after) setShare(current + step)
  else if (event.key === 'Home') setShare(minimum.value)
  else if (event.key === 'End') setShare(100 - minimum.value)
  else return
  event.preventDefault()
}

onMounted(() => {
  if (!handle.value?.parentElement) return
  observer = new ResizeObserver(measure)
  observer.observe(handle.value.parentElement)
  measure()
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    ref="handle"
    class="workspace-divider"
    :class="{ 'is-dragging': drag }"
    :data-axis="axis"
    role="separator"
    tabindex="0"
    :aria-label="axis === 'x' ? 'Resize pane widths' : 'Resize pane heights'"
    :aria-orientation="axis === 'x' ? 'vertical' : 'horizontal'"
    :aria-valuemin="minimum"
    :aria-valuemax="100 - minimum"
    :aria-valuenow="Math.min(100 - minimum, Math.max(minimum, modelValue))"
    @pointerdown.prevent="start"
    @pointermove="move"
    @lostpointercapture="stop"
    @keydown="keyboard"
    @dblclick="setShare(50)"
  ></div>
</template>
