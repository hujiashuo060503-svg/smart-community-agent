<script setup lang="ts">
import type { ApprovalItem } from "../types/chat";

defineProps<{
  approval: ApprovalItem;
}>();

const emit = defineEmits<{
  (e: "decide", approved: boolean): void;
}>();
</script>

<template>
  <div class="approval-card" :class="`approval-${approval.status}`">
    <div class="approval-head">
      <span class="approval-badge">HITL 写操作安全确认</span>
      <code class="approval-tool">{{ approval.tool }}</code>
    </div>

    <p class="approval-summary">{{ approval.summary }}</p>

    <pre class="approval-args">{{ JSON.stringify(approval.args, null, 2) }}</pre>

    <div v-if="approval.status === 'pending'" class="approval-actions">
      <button type="button" class="btn-primary" @click="emit('decide', true)">确认提交</button>
      <button type="button" class="btn-ghost" @click="emit('decide', false)">取消操作</button>
    </div>

    <div v-else-if="approval.status === 'submitting'" class="approval-status muted">
      正在执行工单写入...
    </div>

    <div v-else-if="approval.status === 'approved'" class="approval-status ok">
      ✓ 已确认并执行成功
      <pre v-if="approval.result" class="approval-result">{{ JSON.stringify(approval.result, null, 2) }}</pre>
    </div>

    <div v-else class="approval-status cancelled">
      ✕ 您已取消本次写操作
    </div>
  </div>
</template>
