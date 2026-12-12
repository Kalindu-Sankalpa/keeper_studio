<script setup lang="ts">
import { icons, type IconName } from '../icons'
defineProps<{ name: IconName }>()
</script>

<template>
  <span class="symbol" aria-hidden="true">{{ icons[name] }}</span>
</template>
