<script setup lang="ts">
import { onMounted, ref, useId } from 'vue'
import Icon from './Icon.vue'
defineProps<{ title: string; wide?: boolean; busy?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const heading = useId()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
</script>
<template>
  <dialog
    ref="dialog"
    :class="{ wide }"
    :aria-labelledby="heading"
    v-scroll-edges
    @cancel.prevent="!busy && emit('close')"
  >
    <header class="dialog-title">
      <h2 :id="heading">{{ title }}</h2>
      <button class="icon" aria-label="Close dialog" :disabled="busy" @click="emit('close')">
        <Icon name="close" />
      </button>
    </header>
    <slot />
  </dialog>
</template>
