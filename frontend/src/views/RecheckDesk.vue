<template>
  <section class="page recheck-desk" data-testid="recheck-desk">
    <header class="page-head">
      <div>
        <h2>净化复核办理</h2>
        <p class="page-desc">
          由白名单项「停用」发起的净化重核办理：同稿仍有等效许可时关联记录保持可用；停用最后一条同样许可时，
          领用表、盘点表等关联记录进入同一轮重核。跨稿件、strong/aria-label 等近似许可不算替代。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn" type="button" data-testid="recheck-refresh" @click="refresh">刷新台账</button>
        <RouterLink class="btn primary" to="/whitelist">去白名单项发起停用</RouterLink>
        <RouterLink class="btn" to="/sanitize">去净化记录办理重核</RouterLink>
      </div>
    </header>

    <div class="stat-row">
      <article class="stat-card">
        <span class="stat-label">停用办理总数</span>
        <strong class="stat-value">{{ cases.length }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">待核任务</span>
        <strong class="stat-value rc-warn-text" data-testid="desk-pending-total">{{ pendingTotal }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已办结重核</span>
        <strong class="stat-value rc-ok-text">{{ doneTotal }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span class="legend-item">状态口径：已停用 = 白名单许可本身已停用；仍有一笔待核 = 两笔关联记录完成一笔；停用仍在走这两笔复核 = 两笔均待核。</span>
    </p>

    <div v-if="!cases.length" class="rc-empty card">
      <h3>还没有停用发起的净化复核办理</h3>
      <p>在「白名单项」中对纸品稿的 strong/title 许可点击「停用」，系统会自动核对等效许可并安排受影响的净化记录重核。</p>
      <RouterLink class="btn primary" to="/whitelist">前往白名单项</RouterLink>
    </div>

    <article v-for="caseItem in cases" :key="caseItem.id" class="rc-case-card card" :data-testid="`desk-case-${caseItem.code}`">
      <header class="rc-case-head">
        <div>
          <h3>办理 {{ caseItem.code }}</h3>
          <p class="rc-subline">
            白名单#{{ caseItem.deactivation.rowId }} · {{ caseItem.deactivation.label }}
            <code class="rc-chip">{{ caseItem.deactivation.signature }}</code>
            · 稿件「{{ caseItem.deactivation.manuscript || '—' }}」
            · {{ fmtTime(caseItem.deactivation.stoppedAt) }}
          </p>
        </div>
        <span class="rc-badge done" data-testid="desk-deactivated-badge">已停用</span>
      </header>

      <div class="rc-progress-box" :data-testid="`desk-progress-${caseItem.code}`">
        <p class="rc-headline" :class="`phase-${progressOf(caseItem).phase}`">{{ progressOf(caseItem).headline }}</p>
        <p class="rc-progress-detail">{{ progressOf(caseItem).detail }}</p>
      </div>

      <ul class="rc-task-list">
        <li v-for="link in caseItem.links" :key="`${link.rowId}-${link.pair}`" class="rc-task-item">
          <div class="rc-task-main">
            <strong>「{{ link.recordName }}」</strong>
            <code class="rc-chip">{{ link.pair }}</code>
            <span class="rc-badge" :class="badgeClass(caseItem, link)">{{ statusText(caseItem, link) }}</span>
            <span class="rc-reason">{{ link.reason }}</span>
          </div>
          <div class="rc-task-ops">
            <RouterLink v-if="taskOf(caseItem, link)?.status === '待核'" class="btn primary sm"
              :to="`/sanitize?recheckTask=${taskOf(caseItem, link)!.id}`"
              :data-testid="`desk-open-task-${link.rowId}`">到净化记录重核</RouterLink>
            <RouterLink v-else-if="taskOf(caseItem, link)?.status === '已办结'" class="btn sm"
              :to="`/sanitize?recheckTask=${taskOf(caseItem, link)!.id}`"
              :data-testid="`desk-review-task-${link.rowId}`">回查原稿与合格结果</RouterLink>
            <RouterLink class="btn sm" :to="`/whitelist?case=${caseItem.id}`"
              :data-testid="`desk-reopen-case-${caseItem.code}`">重新打开原停用办理</RouterLink>
          </div>
        </li>
      </ul>

      <details class="rc-events">
        <summary>办理记录（含跨页冲突回执）</summary>
        <ul>
          <li v-for="event in caseItem.events" :key="event.id" :class="{ 'rc-event-conflict': event.type === 'conflict' }">
            {{ fmtTime(event.at) }} · {{ event.message }}
          </li>
        </ul>
      </details>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  caseProgress,
  type CaseLink,
  type RecheckCase,
  type RecheckTask,
} from '@/domain/recheck'
import { useRecheck } from '@/domain/useRecheck'

const { cases, refresh } = useRecheck()

const pendingTotal = computed(() => cases.value.reduce((sum, item) => sum + item.tasks.filter((task) => task.status === '待核').length, 0))
const doneTotal = computed(() => cases.value.reduce((sum, item) => sum + item.tasks.filter((task) => task.status === '已办结').length, 0))

function progressOf(caseItem: RecheckCase) {
  return caseProgress(caseItem)
}

function taskOf(caseItem: RecheckCase, link: CaseLink): RecheckTask | undefined {
  return link.taskId ? caseItem.tasks.find((task) => task.id === link.taskId) : undefined
}

function badgeClass(caseItem: RecheckCase, link: CaseLink): string {
  const task = taskOf(caseItem, link)
  if (!task) return link.decision === 'kept-usable' ? 'kept' : 'pending'
  return task.status === '已办结' ? 'done' : 'pending'
}

function statusText(caseItem: RecheckCase, link: CaseLink): string {
  const task = taskOf(caseItem, link)
  if (!task) return link.decision === 'kept-usable' ? '保持当前可用' : '待核'
  return task.status === '已办结' ? '已办结' : '待核'
}

function fmtTime(value: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}
</script>

<style scoped>
.card {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 18px;
  margin-bottom: 16px;
}
.rc-empty { text-align: center; padding: 36px 20px; }
.rc-empty p { color: var(--muted); font-size: 13px; max-width: 640px; margin: 8px auto 16px; }
.rc-case-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.rc-case-head h3 { margin: 0 0 4px; font-size: 17px; }
.rc-subline { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.7; }
.rc-warn-text { color: #9a4b00; }
.rc-ok-text { color: #1b5e21; }
</style>
