<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{
  modelValue: string
  mediaDir: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', path: string): void
}>()

const open = ref(false)

const roots = computed(() => props.mediaDir.split('/').filter(Boolean))

const segments = computed(() => props.modelValue.split('/').filter(Boolean))

const activeRoot = computed(() => segments.value[0] ?? roots.value[0] ?? '')

function selectRoot(root: string) {
  const parts = props.mediaDir.split('/').filter(Boolean)
  const idx = parts.indexOf(root)
  emit('update:modelValue', '/' + parts.slice(0, idx + 1).join('/'))
  open.value = false
}

function clickCrumb(index: number) {
  emit('update:modelValue', '/' + segments.value.slice(0, index + 1).join('/'))
}
</script>

<template>
  <div class="relative flex flex-col gap-2.5 rounded-[28px] bg-[var(--surface)] p-3 px-4 border border-[var(--border)]">
    <!-- Dropdown -->
    <button
      type="button"
      class="flex items-center gap-2 w-full px-3.5 py-2.5 rounded-2xl bg-[var(--surface2)] border border-[var(--border)] text-sm font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface3)] cursor-pointer"
      @click="open = !open"
    >
      <svg class="w-4 h-4 text-[var(--text2)] shrink-0" viewBox="0 0 256 256" fill="currentColor">
        <path d="M216,72H131.31L116.69,57.38A16,16,0,0,0,105.37,52H40A24,24,0,0,0,16,76V192a24,24,0,0,0,24,24H216a24,24,0,0,0,24-24V96A24,24,0,0,0,216,72ZM40,76H105.37l14.63,14.62A16,16,0,0,0,134.63,96H216V192H40Z"/>
      </svg>
      <span class="flex-1 text-left truncate">{{ activeRoot || '…' }}</span>
      <svg class="w-3.5 h-3.5 text-[var(--text2)] shrink-0 transition-transform" :class="{ 'rotate-180': open }" viewBox="0 0 256 256" fill="currentColor">
        <path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z"/>
      </svg>
    </button>

    <!-- Click-outside backdrop -->
    <div v-if="open" class="fixed inset-0 z-[9]" @click="open = false" />

    <!-- Dropdown menu -->
    <div
      v-if="open"
      class="absolute left-4 right-4 top-[calc(100%-8px)] z-10 rounded-2xl bg-[var(--surface3)] border border-[var(--border)] p-1 shadow-lg"
    >
      <button
        v-for="root in roots"
        :key="root"
        type="button"
        class="flex items-center gap-2 w-full px-3 py-2 rounded-xl text-sm font-medium transition-colors cursor-pointer"
        :class="root === activeRoot ? 'bg-[var(--accent-glow)] text-[var(--accent)]' : 'text-[var(--text)] hover:bg-[var(--surface2)]'"
        @click="selectRoot(root)"
      >
        {{ root }}
      </button>
    </div>

    <!-- Breadcrumb -->
    <nav class="flex items-center gap-1.5 px-1 text-[13px]">
      <template v-for="(seg, i) in segments" :key="i">
        <span v-if="i > 0" class="text-[var(--text2)] opacity-40 text-xs">/</span>
        <button
          type="button"
          class="px-2 py-1 rounded-lg font-medium transition-colors cursor-pointer"
          :class="i === segments.length - 1
            ? 'text-[var(--text)] font-semibold'
            : 'text-[var(--text2)] hover:bg-[var(--surface3)] hover:text-[var(--accent)]'"
          @click="i < segments.length - 1 ? clickCrumb(i) : undefined"
        >
          {{ seg }}
        </button>
      </template>
    </nav>
  </div>
</template>
