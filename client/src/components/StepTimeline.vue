<script setup lang="ts">
import { ref } from "vue";
import type { PlanStepItem, RouteTrace, ToolTraceItem } from "../types/chat";

defineProps<{
  route?: RouteTrace;
  planSteps?: PlanStepItem[];
  toolTraces?: ToolTraceItem[];
  latencyMs?: number;
  streaming?: boolean;
}>();

const expanded = ref(true);
</script>

<template>
  <div v-if="route || (toolTraces && toolTraces.length > 0)" class="timeline-card">
    <button type="button" class="timeline-header" @click="expanded = !expanded">
      <span class="timeline-title">
        <span class="dot" :class="{ pulse: streaming }"></span>
        Agent 执行链路
        <span v-if="route?.skipPlanning" class="badge badge-fast">启发式直连 · 跳过规划</span>
        <span v-else-if="planSteps && planSteps.length > 0" class="badge badge-dag">
          DAG 规划 · {{ planSteps.length }} 步
        </span>
      </span>
      <span class="timeline-meta">
        <span v-if="latencyMs">{{ latencyMs }}ms</span>
        <span>{{ expanded ? "收起 ▴" : "展开 ▾" }}</span>
      </span>
    </button>

    <div v-if="expanded" class="timeline-body">
      <div v-if="route" class="trace-row">
        <span class="trace-tag">路由</span>
        <span>命中意图：<b>{{ route.intents.join(" / ") }}</b>（{{ route.reason }}）</span>
      </div>

      <div v-if="planSteps && planSteps.length > 0" class="trace-row">
        <span class="trace-tag">规划</span>
        <div class="plan-list">
          <div v-for="s in planSteps" :key="s.id" class="plan-chip">
            <b>{{ s.id }}</b> → {{ s.agent }}：{{ s.query }}
            <span v-if="s.dependsOn.length > 0" class="dep-tag">依赖 {{ s.dependsOn.join(",") }}</span>
          </div>
        </div>
      </div>

      <div v-for="t in toolTraces" :key="t.id" class="trace-row">
        <span class="trace-tag" :class="`tag-${t.status}`">
          {{ t.status === "running" ? "调用中" : t.status === "success" ? "已完成" : "失败" }}
        </span>
        <div class="tool-detail">
          <div>
            <b>{{ t.agent }}</b> · <code>{{ t.tool }}</code>
            <span v-if="t.durationMs !== undefined" class="muted">（{{ t.durationMs }}ms）</span>
          </div>
          <div v-if="t.summary" class="muted">{{ t.summary }}</div>
        </div>
      </div>
    </div>
  </div>
</template>
