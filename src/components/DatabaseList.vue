<script setup lang="ts">
import Icon from './Icon.vue'

defineProps<{
  databases: string[]
  active: string
  busy?: boolean
  manageable?: boolean
  serverView?: boolean
  numbered?: boolean
}>()
defineEmits<{ select: [name: string]; refresh: []; manage: [] }>()
</script>

<template>
  <section class="database-list">
    <div class="panel-title">
      <span>Databases</span>
      <div class="panel-actions">
        <button
          v-if="manageable"
          class="icon"
          title="Manage databases"
          aria-label="Manage databases"
          :disabled="busy"
          @click="$emit('manage')"
        >
          <Icon name="tune" />
        </button>
        <button
          class="icon"
          title="Refresh databases"
          aria-label="Refresh databases"
          :disabled="busy"
          @click="$emit('refresh')"
        >
          <Icon name="refresh" />
        </button>
      </div>
    </div>
    <nav class="database-items" aria-label="Databases" v-scroll-edges>
      <button
        v-if="serverView"
        class="plain database-item"
        :class="{ selected: !active }"
        :aria-pressed="!active"
        :disabled="busy"
        @click="$emit('select', '')"
      >
        <Icon name="dns" /><span>Server overview</span>
      </button>
      <button
        v-for="name in databases"
        :key="name"
        class="plain database-item"
        :class="{ selected: active === name }"
        :aria-pressed="active === name"
        :disabled="busy"
        :title="name"
        @click="$emit('select', name)"
      >
        <Icon name="database" /><span>{{ numbered ? 'Database ' + name : name }}</span>
      </button>
      <p v-if="!databases.length" class="database-list-empty">No databases listed.</p>
    </nav>
  </section>
</template>
