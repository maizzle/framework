<script setup lang="ts">
import { useSlots, computed, inject } from 'vue'
import { RenderContextKey } from '../composables/renderContext'
import { outputMarkers } from '../utils/output-markers'
import { vnodesToText } from './utils.ts'

const props = defineProps({
  /**
   * Explicit number of filler sequences to render. When omitted, the count
   * is auto-derived to fill our default 200-char inbox preview budget.
   */
  spaces: {
    type: Number,
    default: undefined,
  },
})

const slots = useSlots()

/**
 * Inbox preview budget. Pad with invisible fillers so the client
 * doesn't pull body content into the snippet.
 */
const PREVIEW_LENGTH = 200

const text = computed(() => vnodesToText(slots.default?.()))
const fillerCount = computed(() =>
  props.spaces !== undefined
    ? Math.max(0, props.spaces)
    : Math.max(0, PREVIEW_LENGTH - text.value.length),
)

const ctx = inject(RenderContextKey, null)
const [start, end] = ctx ? outputMarkers(ctx, 'HO') : ['', '']
</script>

<template>
  <Teleport to="body:start">
    {{ start }}<div style="display: none">{{ text }}<template v-for="i in fillerCount" :key="i">&#8199;&#65279;&#847; </template>&nbsp;</div>{{ end }}
  </Teleport>
</template>
