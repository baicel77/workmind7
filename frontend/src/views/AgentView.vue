<!-- frontend/src/views/AgentView.vue -->
<template>
  <div class="agent-view">
    <aside class="task-panel">
      <div class="panel-header">
        <span class="panel-title">任务 Agent</span>
        <button v-if="agentStore.tasks.length" class="btn-text-sm" @click="agentStore.clearTasks()">清空</button>
      </div>
      <div class="task-input-area">
        <textarea v-model="taskText" class="task-textarea" placeholder="描述你的任务，Agent 会自动拆解步骤..." :disabled="agentStore.running" @keydown.ctrl.enter="runTask" rows="4" />
        <div class="input-actions">
          <span class="hint">Ctrl+Enter 执行</span>
          <button class="btn btn-primary" @click="runTask" :disabled="!taskText.trim() || agentStore.running">{{ agentStore.running ? '执行中...' : '执行任务' }}</button>
        </div>
      </div>
      <div class="examples-section">
        <div class="section-label">示例任务</div>
        <div v-for="ex in agentStore.examples" :key="ex.title" class="example-item" @click="useExample(ex.task)" :class="{ disabled: agentStore.running }">
          <div class="ex-content">
            <div class="ex-title">{{ ex.title }}</div>
            <div class="ex-desc">{{ ex.task.slice(0, 40) }}...</div>
          </div>
        </div>
      </div>
      <div class="tools-section">
        <div class="section-label">可用工具（{{ agentStore.toolList.length }}）</div>
        <div class="tool-chips">
          <div v-for="t in agentStore.toolList" :key="t.name" class="tool-chip" :title="t.description">{{ t.label }}</div>
        </div>
      </div>
    </aside>
    <main class="execution-panel" ref="taskListEl">
      <div v-if="!agentStore.tasks.length" class="empty-state">
        <div class="empty-title">任务执行 Agent</div>
        <div class="empty-desc">在左侧输入任务，Agent 会自动规划步骤，调用合适的工具完成</div>
        <div class="feature-tags">
          <span class="tag tag-blue">联网搜索</span>
          <span class="tag tag-green">知识库检索</span>
          <span class="tag tag-purple">数学计算</span>
          <span class="tag tag-amber">生成报告</span>
        </div>
      </div>
      <div v-else class="task-list" ref="taskListEl">
        <div v-for="task in agentStore.tasks" :key="task.id" class="task-block">
          <div class="task-header">
            <div class="task-meta">
              <span class="task-status-dot" :class="`dot-${task.status}`" />
              <span class="task-index">任务 #{{ task.id }}</span>
              <span class="task-time">{{ formatTime(task.startTime) }}</span>
              <span v-if="task.duration" class="task-duration">{{ (task.duration / 1000).toFixed(1) }}s</span>
            </div>
            <div class="task-desc">{{ task.task }}</div>
          </div>
          <div v-if="task.steps.length" class="steps-list">
            <ToolCallCard v-for="step in task.steps" :key="step.id" :step="step" />
          </div>
          <div v-if="task.status === 'running' && !task.steps.length" class="thinking-hint">
            <div class="spinner" /><span>Agent 正在思考...</span>
          </div>
          <div v-if="task.answer" class="final-answer">
            <div class="answer-header">
              <span>最终回答</span>
              <button class="btn-copy" @click="copyAnswer(task.answer)">复制</button>
            </div>
            <div class="answer-content markdown-body" v-html="renderMd(task.answer)" />
            <span v-if="task.status === 'running' && task.answer" class="cursor-blink" />
          </div>
          <div v-if="task.status === 'error'" class="error-hint">{{ task.answer || '任务执行失败，请重试' }}</div>
          <!-- 当前任务块内部底部锚点：用于跟随流式输出滚动 -->
          <div :ref="el => setTaskBottomRef(task.id, el)" class="scroll-anchor" />
        </div>
      </div>
    </main>
  </div>
</template>
<script setup>
import { ref, onMounted, watch, nextTick, computed } from 'vue'
import { marked } from 'marked'
import hljs from 'highlight.js'
import { useAgentStore } from '@/stores/agent.js'
import { useAppStore } from '@/stores/app.js'
import ToolCallCard from '@/components/agent/ToolCallCard.vue'

const agentStore = useAgentStore()
const appStore   = useAppStore()
const taskText   = ref('')
const taskListEl = ref(null)   // 整个任务列表容器
const bottomEl   = ref(null)   // 当前任务块内部的滚动锚点（用于滚到底）

// 收集每个任务块内部的"底部锚点"引用，key=taskId
const taskBottomRefs = new Map()
function setTaskBottomRef(taskId, el) {
  if (el) taskBottomRefs.set(taskId, el)
  else    taskBottomRefs.delete(taskId)
}

// 当前正在运行的任务（如果有），否则取最新一条
const activeTask = computed(() => {
  return agentStore.tasks.find(t => t.status === 'running') || agentStore.tasks[0] || null
})
// 当前任务块内部的滚动锚点
const activeBottomEl = computed(() => {
  const t = activeTask.value
  return t ? taskBottomRefs.get(t.id) || null : null
})
// 当前任务的 length（steps）和 answer 字符串长度用作流式监听的触发器
const activeStepCount = computed(() => activeTask.value?.steps.length ?? 0)
const activeAnswerLen = computed(() => activeTask.value?.answer?.length ?? 0)

// 任务列表长度变化 → 新任务 unshift 到列表头部，自动滚到顶部
watch(
  () => agentStore.tasks.length,
  async (newLen, oldLen) => {
    if (newLen > (oldLen ?? 0)) {
      // 新任务 unshift 到列表头部，需要滚到顶部让用户看到最新任务
      await nextTick()
      requestAnimationFrame(() => {
        taskListEl.value?.scrollTo({ top: 0, behavior: 'smooth' })
      })
    }
  }
)

// 当前任务的步骤新增（工具调用）→ 滚到当前任务块底部跟随
watch(activeStepCount, async () => {
  if (!activeTask.value) return
  await nextTick()
  activeBottomEl.value?.scrollIntoView({ behavior: 'instant', block: 'end' })
})

// 当前任务的流式 token 追加 → 滚到当前任务块底部跟随
watch(activeAnswerLen, async () => {
  if (!activeTask.value) return
  await nextTick()
  activeBottomEl.value?.scrollIntoView({ behavior: 'instant', block: 'end' })
})

marked.setOptions({ highlight: (c, l) => l && hljs.getLanguage(l) ? hljs.highlight(c, { language: l }).value : c, breaks: true })
function renderMd(t) { try { return marked(t || '') } catch { return t } }
function formatTime(iso) { return iso ? new Date(iso).toLocaleTimeString('zh-CN', { hour:'2-digit', minute:'2-digit', second:'2-digit' }) : '' }
async function runTask() { if (!taskText.value.trim() || agentStore.running) return; const t = taskText.value.trim(); taskText.value = ''; await agentStore.runTask(t) }
function useExample(task) { if (!agentStore.running) taskText.value = task }
async function copyAnswer(text) { await navigator.clipboard.writeText(text); appStore.toast.success('已复制') }
onMounted(() => agentStore.loadMeta())
</script>
<style scoped>
.agent-view { display:flex; height:100%; overflow:hidden; background:var(--color-bg); }
.task-panel { width:300px; flex-shrink:0; background:var(--color-surface); border-right:1px solid var(--color-border); display:flex; flex-direction:column; overflow-y:auto; }
.panel-header { display:flex; align-items:center; justify-content:space-between; padding:14px 16px 10px; border-bottom:1px solid var(--color-border-light); flex-shrink:0; }
.panel-title { font-size:14px; font-weight:700; color:var(--color-text); }
.btn-text-sm { font-size:11px; color:var(--color-text-muted); background:none; border:none; cursor:pointer; }
.task-input-area { padding:var(--space-md); border-bottom:1px solid var(--color-border-light); }
.task-textarea { width:100%; padding:10px 12px; background:var(--color-bg); border:1.5px solid var(--color-border); border-radius:var(--radius-lg); font-size:13px; line-height:1.65; color:var(--color-text); resize:none; box-sizing:border-box; font-family:inherit; transition:border-color var(--transition); }
.task-textarea:focus { border-color:var(--color-primary); outline:none; }
.task-textarea:disabled { opacity:.65; }
.input-actions { display:flex; align-items:center; justify-content:space-between; margin-top:8px; }
.hint { font-size:11px; color:var(--color-text-muted); }
.examples-section, .tools-section { padding:var(--space-md); }
.section-label { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.06em; color:var(--color-text-muted); margin-bottom:8px; }
.example-item { display:flex; gap:8px; padding:8px 10px; border-radius:var(--radius-md); cursor:pointer; transition:background var(--transition); margin-bottom:4px; }
.example-item:hover:not(.disabled) { background:var(--color-border-light); }
.example-item.disabled { opacity:.5; cursor:not-allowed; }
.ex-title { font-size:12px; font-weight:600; color:var(--color-text); margin-bottom:2px; }
.ex-desc  { font-size:11px; color:var(--color-text-muted); }
.tool-chips { display:flex; flex-wrap:wrap; gap:5px; }
.tool-chip { display:inline-flex; align-items:center; gap:4px; font-size:11px; padding:3px 9px; background:var(--color-border-light); border:1px solid var(--color-border); border-radius:var(--radius-full); color:var(--color-text-sub); white-space:nowrap; }
.tool-chip .el-icon { font-size:12px; }
.execution-panel { flex:1; overflow-y:auto; padding:var(--space-lg) var(--space-xl); }
.scroll-anchor { height:0; pointer-events:none; }
.empty-state { height:100%; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; color:var(--color-text-muted); text-align:center; }
.empty-title { font-size:18px; font-weight:600; color:var(--color-text); }
.empty-desc { font-size:13px; max-width:380px; line-height:1.7; }
.feature-tags { display:flex; gap:8px; flex-wrap:wrap; justify-content:center; margin-top:4px; }
.task-list { display:flex; flex-direction:column; gap:var(--space-xl); }
.task-block { background:var(--color-surface); border:1px solid var(--color-border); border-radius:var(--radius-xl); overflow:hidden; }
.task-header { padding:14px 18px 12px; border-bottom:1px solid var(--color-border-light); background:var(--color-bg); }
.task-meta { display:flex; align-items:center; gap:8px; margin-bottom:6px; }
.task-status-dot { width:7px; height:7px; border-radius:50%; flex-shrink:0; }
.task-index { font-size:11px; font-weight:700; color:var(--color-text-muted); font-family:var(--font-mono); }
.task-time  { font-size:11px; color:var(--color-text-muted); }
.task-duration { font-size:11px; color:var(--color-success); font-weight:600; }
.task-desc { font-size:14px; font-weight:500; color:var(--color-text); line-height:1.6; }
.steps-list { padding:var(--space-md) var(--space-lg); display:flex; flex-direction:column; gap:8px; }
.thinking-hint { display:flex; align-items:center; gap:10px; padding:var(--space-md) var(--space-lg); font-size:13px; color:var(--color-text-muted); }
.final-answer { padding:var(--space-md) var(--space-lg) var(--space-lg); border-top:1px solid var(--color-border-light); }
.answer-header { display:flex; align-items:center; gap:8px; margin-bottom:10px; font-size:12px; font-weight:600; color:var(--color-text-sub); }
.btn-copy { margin-left:auto; padding:2px 10px; font-size:11px; background:var(--color-border-light); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-sub); cursor:pointer; transition:all var(--transition); }
.btn-copy:hover { background:var(--color-primary-bg); color:var(--color-primary); }
.answer-content { font-size:14px; line-height:1.75; color:var(--color-text); }
.error-hint { display:flex; align-items:center; gap:6px; padding:var(--space-md) var(--space-lg); color:var(--color-danger); font-size:13px; background:#fef2f2; border-top:1px solid #fecaca; }
</style>
