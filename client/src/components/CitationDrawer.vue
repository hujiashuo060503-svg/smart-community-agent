<script setup lang="ts">
import type { SourceItem } from "../types/chat";

defineProps<{
  open: boolean;
  sources: SourceItem[];
}>();

const emit = defineEmits<{
  (e: "close"): void;
}>();
</script>

<template>
  <div v-if="open" class="drawer-mask" @click.self="emit('close')">
    <aside class="drawer-panel">
      <div class="drawer-header">
        <h3>政策引用溯源（父子分块 RAG）</h3>
        <button type="button" class="btn-icon" @click="emit('close')">✕</button>
      </div>
      <div class="drawer-content">
        <div v-for="item in sources" :key="item.parentId" class="source-card">
          <div class="source-top">
            <span class="source-idx">[{{ item.index }}]</span>
            <span class="source-title">{{ item.docTitle }}</span>
            <span v-if="item.score !== undefined" class="source-score">
              匹配度 {{ (item.score * 100).toFixed(1) }}%
            </span>
          </div>
          <div v-if="item.sectionTitle" class="source-section">{{ item.sectionTitle }}</div>
          <p class="source-snippet">{{ item.snippet }}</p>
        </div>
      </div>
    </aside>
  </div>
</template>
