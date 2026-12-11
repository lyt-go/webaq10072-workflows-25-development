<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">登记{{ meta.entity }}</button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">导出{{ meta.name }}清单</button>
        <button class="btn" type="button" @click="batchConfirm">批量提交确认</button>
        <RouterLink class="btn recheck-entry" to="/recheck" data-testid="recheck-desk-link">
          净化复核办理<span v-if="pendingCount > 0" class="rc-count" data-testid="recheck-pending-count">{{ pendingCount }}</span>
        </RouterLink>
        <button class="btn" type="button" @click="resetCurrentModule">重置本模块</button>
      </div>
    </header>

    <p v-if="notice" class="rc-notice" role="status" data-testid="recheck-notice">{{ notice }}</p>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">{{ item.status }}：{{ item.count }}</span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>净化复核办理</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="rc-cell">
            <template v-if="meta.key === 'whitelist'">
              <template v-if="linkedCaseOf(row)">
                <span class="rc-badge" :class="phaseClass(linkedCaseOf(row)!)" :data-testid="`whitelist-case-badge-${row.id}`">{{ shortPhase(linkedCaseOf(row)!) }}</span>
                <button class="link rc-case-link" type="button" :data-testid="`whitelist-case-${row.id}`" @click="openCaseByRow(row)">停用办理</button>
              </template>
              <template v-else-if="!canStop(row)">
                <span class="rc-badge done">已停用</span>
                <button class="link rc-case-link" type="button" :data-testid="`whitelist-start-${row.id}`" @click="openDeactivate(row)">发起净化复核</button>
              </template>
              <span v-else class="rc-muted">停用入口见右侧动作列</span>
            </template>
            <template v-else-if="meta.key === 'sanitize'">
              <template v-if="taskLocOf(row)">
                <span class="rc-badge" :class="taskLocOf(row)!.task.status === '已办结' ? 'done' : 'pending'"
                  :data-testid="`sanitize-recheck-badge-${row.id}`">
                  {{ taskLocOf(row)!.task.status === '已办结' ? '已重核合格' : '待重核' }}
                </span>
              </template>
              <span v-else class="rc-muted">—</span>
            </template>
            <span v-else class="rc-muted">—</span>
          </td>
          <td class="row-actions">
            <button v-for="action in rowActions(row)" :key="action" class="link" type="button"
              :data-testid="`action-${row.id}-${action}`"
              :aria-label="action === '停用' ? `停用白名单许可 ${row['标签名称']} ${row['允许属性']} 并发起净化复核` : undefined"
              @click="runAction(action, row)">{{ action }}</button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 3" class="empty-state">暂无{{ meta.name }}数据，可先登记{{ meta.entity }}</td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`"
            :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <!-- 白名单停用发起净化复核 -->
    <div v-if="deactivateRow" class="modal-backdrop" data-testid="deactivate-modal" role="presentation">
      <div class="modal rc-modal" role="dialog" aria-modal="true" aria-label="停用白名单许可并发起净化复核">
        <h3>停用白名单许可 · 发起净化复核</h3>
        <div class="rc-license-box" data-testid="deactivate-license">
          <p><span class="rc-k">白名单项</span>{{ deactivateRow['标签名称'] }}<template v-if="deactivateRow['允许属性']"> · 允许属性：{{ deactivateRow['允许属性'] }}</template></p>
          <p><span class="rc-k">稿件</span>{{ deactivateRow['稿件标识'] || '—' }}</p>
          <p><span class="rc-k">许可签名</span><code class="rc-chip">{{ preview?.target.signature ?? licenseSignatureOf(deactivateRow) }}</code></p>
        </div>

        <div v-if="preview" class="rc-impact">
          <h4>本次停用的影响核对</h4>
          <ul v-if="preview.affected.length" class="rc-impact-list">
            <li v-for="link in preview.affected" :key="`a-${link.rowId}-${link.pair}`" class="rc-impact-item recheck">
              <span class="rc-badge pending">进入重核</span>
              <strong>「{{ link.recordName }}」</strong>依赖 {{ link.pair }}，本稿已无等效许可，将进入这一次净化复核
            </li>
          </ul>
          <ul v-if="preview.kept.length" class="rc-impact-list">
            <li v-for="link in preview.kept" :key="`k-${link.rowId}-${link.pair}`" class="rc-impact-item kept">
              <span class="rc-badge kept">保持可用</span>
              <strong>「{{ link.recordName }}」</strong>仍有等效许可 <code>{{ link.equivalentLabel }}</code>（白名单#{{ link.equivalentRowId }}），两笔保持当前已确认可用
            </li>
          </ul>
          <p v-if="!preview.affected.length && !preview.kept.length" class="rc-muted">未发现依靠该许可确认的同稿净化记录；停用后仅更新白名单项状态。</p>
        </div>
        <p class="rc-rule-note">
          规则：停用一条后本稿仍有等效许可时，领用表、盘点表保持当前可用；停用本稿最后一条同样许可时，两笔都进入本次重核。
          同稿的 strong/aria-label、其它稿件自己的 strong/title 均不算等效替代。
        </p>
        <p v-if="errorMessage" class="error-text" role="alert">{{ errorMessage }}</p>
        <div class="page-actions">
          <button class="btn" type="button" :disabled="busy" @click="deactivateRow = null">取消</button>
          <button class="btn primary" type="button" data-testid="confirm-deactivate" :disabled="busy" @click="confirmDeactivate">
            {{ busy ? '办理中…' : '确认停用并发起复核' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 原停用办理（从白名单项重新打开） -->
    <div v-if="activeCase" class="modal-backdrop" data-testid="case-modal" role="presentation">
      <div class="modal rc-modal" role="dialog" aria-modal="true" :aria-label="`停用办理 ${activeCase.code}`">
        <h3>停用办理 <span class="rc-code">{{ activeCase.code }}</span></h3>
        <div class="rc-license-box">
          <p>
            <span class="rc-k">白名单许可</span>{{ activeCase.deactivation.label }}
            <code class="rc-chip">{{ activeCase.deactivation.signature }}</code>
          </p>
          <p><span class="rc-k">所属稿件</span>{{ activeCase.deactivation.manuscript || '—' }}</p>
          <p><span class="rc-k">停用时间</span>{{ fmtTime(activeCase.deactivation.stoppedAt) }}</p>
          <p><span class="rc-k">许可状态</span><span class="rc-badge done" data-testid="case-deactivated-badge">已停用</span></p>
        </div>

        <div class="rc-progress-box" data-testid="case-progress">
          <p class="rc-headline" :class="`phase-${caseProgress(activeCase).phase}`">{{ caseProgress(activeCase).headline }}</p>
          <p class="rc-progress-detail">{{ caseProgress(activeCase).detail }}</p>
        </div>

        <ul class="rc-task-list" data-testid="case-links">
          <li v-for="link in activeCase.links" :key="`link-${link.rowId}-${link.pair}`" class="rc-task-item">
            <div class="rc-task-main">
              <strong>「{{ link.recordName }}」</strong>
              <code class="rc-chip">{{ link.pair }}</code>
              <span class="rc-badge" :class="linkBadgeClass(activeCase, link)">{{ linkStatusText(activeCase, link) }}</span>
              <span class="rc-reason">{{ link.reason }}</span>
            </div>
            <div class="rc-task-ops">
              <button v-if="taskOfLink(activeCase, link)?.status === '待核'" class="btn primary sm" type="button"
                :data-testid="`case-open-task-${link.rowId}`"
                @click="openEditor(activeCase!.id, taskOfLink(activeCase, link)!.id, 'edit')">打开重核</button>
              <button v-else-if="taskOfLink(activeCase, link)?.status === '已办结'" class="btn sm" type="button"
                :data-testid="`case-review-task-${link.rowId}`"
                @click="openEditor(activeCase!.id, taskOfLink(activeCase, link)!.id, 'review')">查看回查</button>
            </div>
          </li>
        </ul>

        <details class="rc-events">
          <summary>办理记录</summary>
          <ul>
            <li v-for="event in activeCase.events" :key="event.id">{{ fmtTime(event.at) }} · {{ event.message }}</li>
          </ul>
        </details>

        <div class="page-actions">
          <button class="btn" type="button" data-testid="close-case" @click="caseDialogId = null">关闭办理</button>
        </div>
      </div>
    </div>

    <!-- 净化重核编辑器：纯文本，不生成 strong 节点；提交后可回查原稿与合格结果 -->
    <div v-if="editorSession" class="modal-backdrop" data-testid="recheck-modal" role="presentation">
      <div class="modal rc-modal rc-editor-modal" role="dialog" aria-modal="true" :aria-label="`净化重核 ${editorSession.recordName}`">
        <h3>净化复核 ·「{{ editorSession.recordName }}」 <code class="rc-chip">{{ editorSession.pair }}</code></h3>
        <p class="rc-subline">办理 {{ editorCase?.code ?? editorSession.caseId }} · 所属稿件 {{ editorSession.manuscript || '—' }}</p>

        <div v-if="editorError" class="rc-conflict" role="alert"
          :data-testid="editorError.includes('冲突') ? 'recheck-conflict' : 'recheck-error'">
          {{ editorError }}
        </div>
        <div v-if="editorError && editorTask?.status === '已办结' && editorSession.mode === 'edit'" class="rc-conflict-actions">
          <button class="btn sm" type="button" data-testid="recheck-view-winner" @click="switchEditorToReview">查看另一页面已留存的合格结果</button>
        </div>

        <template v-if="editorSession.mode === 'edit'">
          <label class="rc-field-label" for="recheck-original-view">原稿（净化记录输入片段，全程保留）</label>
          <pre id="recheck-original-view" class="rc-pre" data-testid="recheck-original">{{ editorSession.original || '（无原稿快照）' }}</pre>

          <label class="rc-field-label" for="recheck-editor-text">待核的旧样式（仅作为文本供编辑；提交结果不会生成 strong 强调节点）</label>
          <textarea id="recheck-editor-text" ref="editorTextarea" v-model="editText" class="rc-textarea"
            data-testid="recheck-editor-text" rows="7" spellcheck="false" autocomplete="off"></textarea>

          <label class="rc-field-label">当前有效结果预览（按纯文本呈现）</label>
          <pre class="rc-pre rc-preview" data-testid="recheck-preview">{{ editText || '（空）' }}</pre>

          <div class="page-actions">
            <button class="btn" type="button" :disabled="busy" @click="closeEditor">取消</button>
            <button class="btn primary" type="button" data-testid="recheck-submit" :disabled="busy" @click="submitEditor">
              {{ busy ? '提交中…' : '提交重核（合格普通文字）' }}
            </button>
          </div>
        </template>

        <template v-else>
          <p class="rc-success" data-testid="recheck-success">重核已办结，以下为回查留存：原稿与本次合格结果均可读取。</p>
          <label class="rc-field-label">原稿（输入片段）</label>
          <pre class="rc-pre" data-testid="recheck-original">{{ editorTask?.originalFragment || editorSession.original || '（无原稿快照）' }}</pre>
          <label class="rc-field-label">本次合格结果（可用普通文字）</label>
          <pre class="rc-pre rc-qualified" data-testid="recheck-qualified">{{ editorTask?.qualifiedText || '（暂无合格结果）' }}</pre>
          <p class="rc-meta">办结时间：{{ fmtTime(editorTask?.submittedAt ?? '') }}</p>
          <div class="page-actions">
            <button class="btn" type="button" data-testid="recheck-back-case" @click="backToCase">返回停用办理</button>
            <button class="btn primary" type="button" data-testid="recheck-close" @click="closeEditor">关闭</button>
          </div>
        </template>
      </div>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { createEntry, downloadEntries, listEntries, moduleMeta, runAction as applyAction, batchRunAction, resetModule } from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import {
  caseProgress,
  caseForWhitelistRow,
  deactivateWhitelistRow,
  getCase,
  previewDeactivation,
  submitTaskRecheck,
  type CaseLink,
  type RecheckCase,
  type RecheckTask,
  type StopAnalysis,
  type TaskLocation,
} from '@/domain/recheck'
import { useRecheck } from '@/domain/useRecheck'

const props = defineProps<{ moduleKey: string }>()
const route = useRoute()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const notice = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

const { cases, refresh: refreshCases } = useRecheck()
const pendingCount = computed(() => cases.value.reduce((sum, item) => sum + item.tasks.filter((task) => task.status === '待核').length, 0))

// ---------- 复核弹窗状态 ----------
const deactivateRow = ref<EntryRow | null>(null)
const preview = ref<StopAnalysis | null>(null)
const caseDialogId = ref<string | null>(null)
// 编辑器会话在打开时快照旧样式，弹窗存活期间不被其它标签页的办结刷新打断，
// 这样两个已打开的净化页面可以各自提交，由领域层判定冲突。
interface EditorSession {
  caseId: string
  taskId: string
  mode: 'edit' | 'review'
  recordName: string
  pair: string
  manuscript: string
  original: string
  oldResult: string
}
const editorSession = ref<EditorSession | null>(null)
const editText = ref('')
const editorError = ref('')
const busy = ref(false)
const editorTextarea = ref<HTMLTextAreaElement | null>(null)

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  { label: meta.metrics[2], value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length },
])

const statusSummary = computed(() =>
  meta.statuses.map((status) => ({ status, count: rows.value.filter((row) => String(row.status) === status).length })),
)

function resetFilters() { filters.value = {}; void reload() }

async function exportRows() {
  errorMessage.value = ''
  try { await downloadEntries(meta.key, filters.value) } catch (error) { errorMessage.value = error instanceof Error ? error.message : '导出失败' }
}

function openCreate() { createValues.value = Object.fromEntries(meta.fields.map((field) => [field, ''])); errorMessage.value = ''; showCreate.value = true }

async function submitCreate() {
  creating.value = true; errorMessage.value = ''
  try { const result = await createEntry(meta.key, createValues.value); if (!result.ok) throw new Error(result.message); showCreate.value = false; await reload() }
  catch (error) { errorMessage.value = error instanceof Error ? error.message : '登记失败' }
  finally { creating.value = false }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  // 白名单「停用」走净化复核办理（确认弹窗 + 影响分析 + 建案），不走通用状态流转。
  if (meta.key === 'whitelist' && action === '停用') {
    openDeactivate(row)
    return
  }
  // 净化记录上的「重核 / 查看回查」由复核台账任务驱动。
  if (meta.key === 'sanitize' && (action === '重核' || action === '查看回查')) {
    openTaskByRow(row)
    return
  }
  try { const result = await applyAction(meta.key, Number(row.id), action); if (!result.ok) throw new Error(result.message); await reload() }
  catch (error) { errorMessage.value = error instanceof Error ? error.message : '操作失败' }
}

/**
 * 行内动作：通用动作之外，
 * - 白名单已停用/已有办理的行不再重复给「停用」（复核列提供「停用办理」重开）；
 * - 净化记录仅在存在复核任务时追加「重核」，办结后变为「查看回查」。
 */
function rowActions(row: EntryRow): string[] {
  const actions = [...meta.actions]
  if (meta.key === 'whitelist') {
    if (!canStop(row) || linkedCaseOf(row)) {
      const index = actions.indexOf('停用')
      if (index >= 0) actions.splice(index, 1)
    }
  }
  if (meta.key === 'sanitize') {
    const location = taskLocOf(row)
    if (location) actions.push(location.task.status === '已办结' ? '查看回查' : '重核')
  }
  return actions
}

async function batchConfirm() {
  errorMessage.value = ''
  try { const result = await batchRunAction(meta.key, '提交确认'); errorMessage.value = result.message; await reload() }
  catch (error) { errorMessage.value = error instanceof Error ? error.message : '批量确认失败' }
}

async function resetCurrentModule() {
  if (confirm(`确定要重置${meta.name}模块为初始示例数据吗？`)) { resetModule(meta.key); refreshCases(); await reload() }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber; errorMessage.value = ''
  try { const payload = await listEntries(meta.key, filters.value); if (current !== requestNumber) return; rows.value = payload.items; total.value = payload.total }
  catch (error) { if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败' }
}

// ---------- 复核办理：列表定位 ----------

function canStop(row: EntryRow): boolean {
  return String(row.status ?? '') !== '已停用' && String(row.status ?? '') !== '已撤回' && row.deactivated !== true
}

function licenseSignatureOf(row: EntryRow): string {
  const tag = String(row['标签名称'] ?? '').trim()
  const attrs = String(row['允许属性'] ?? '').trim()
  return attrs ? `${tag}/${attrs.split(',').map((a) => a.trim()).filter(Boolean).join('+')}` : tag
}

function linkedCaseOf(row: EntryRow): RecheckCase | undefined {
  const id = Number(row.id)
  return cases.value.find((item) => item.deactivation.rowId === id)
}

function taskLocOf(row: EntryRow): TaskLocation | undefined {
  const id = Number(row.id)
  // cases 由 useRecheck 在挂载时新鲜读取，并在跨页 storage 事件后刷新。
  for (let i = cases.value.length - 1; i >= 0; i--) {
    const task = [...cases.value[i].tasks].reverse().find((item) => item.rowId === id)
    if (task) return { caseItem: cases.value[i], task }
  }
  return undefined
}

function findTaskById(taskId: string): TaskLocation | undefined {
  for (const caseItem of cases.value) {
    const task = caseItem.tasks.find((item) => item.id === taskId)
    if (task) return { caseItem, task }
  }
  return undefined
}

const activeCase = computed<RecheckCase | undefined>(() => {
  if (!caseDialogId.value) return undefined
  return cases.value.find((item) => item.id === caseDialogId.value) ?? getCase(caseDialogId.value)
})

const editorCase = computed<RecheckCase | undefined>(() => {
  if (!editorSession.value) return undefined
  return cases.value.find((item) => item.id === editorSession.value!.caseId) ?? getCase(editorSession.value!.caseId)
})

const editorTask = computed<RecheckTask | undefined>(() => {
  if (!editorSession.value || !editorCase.value) return undefined
  return editorCase.value.tasks.find((item) => item.id === editorSession.value!.taskId)
})

function phaseClass(caseItem: RecheckCase): string {
  return `phase-${caseProgress(caseItem).phase}`
}

function shortPhase(caseItem: RecheckCase): string {
  switch (caseProgress(caseItem).phase) {
    case 'kept': return '保持可用'
    case 'all-pending': return '两笔待核'
    case 'one-pending': return '一笔待核'
    case 'done': return '复核办结'
  }
}

function taskOfLink(caseItem: RecheckCase, link: CaseLink): RecheckTask | undefined {
  return link.taskId ? caseItem.tasks.find((task) => task.id === link.taskId) : undefined
}

function linkBadgeClass(caseItem: RecheckCase, link: CaseLink): string {
  const task = taskOfLink(caseItem, link)
  if (!task) return link.decision === 'kept-usable' ? 'kept' : 'pending'
  return task.status === '已办结' ? 'done' : 'pending'
}

function linkStatusText(caseItem: RecheckCase, link: CaseLink): string {
  const task = taskOfLink(caseItem, link)
  if (!task) return link.decision === 'kept-usable' ? '保持当前可用' : '待核'
  return task.status === '已办结' ? '已办结' : '待核'
}

function fmtTime(value: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

// ---------- 发起停用 ----------

function openDeactivate(row: EntryRow) {
  errorMessage.value = ''
  notice.value = ''
  deactivateRow.value = row
  try {
    preview.value = previewDeactivation(Number(row.id))
  } catch (error) {
    preview.value = null
    errorMessage.value = error instanceof Error ? error.message : '停用影响分析失败'
  }
}

async function confirmDeactivate() {
  const row = deactivateRow.value
  if (!row || busy.value) return
  busy.value = true
  errorMessage.value = ''
  try {
    const result = deactivateWhitelistRow(Number(row.id))
    refreshCases()
    await reload()
    deactivateRow.value = null
    notice.value = result.summary
    caseDialogId.value = result.case.id
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '停用办理失败'
  } finally {
    busy.value = false
  }
}

function openCaseByRow(row: EntryRow) {
  const caseItem = linkedCaseOf(row) ?? caseForWhitelistRow(Number(row.id))
  if (caseItem) caseDialogId.value = caseItem.id
}

// ---------- 重核编辑/回查 ----------

function openEditor(caseId: string, taskId: string, mode: 'edit' | 'review') {
  editorError.value = ''
  const caseItem = cases.value.find((item) => item.id === caseId) ?? getCase(caseId)
  const task = caseItem?.tasks.find((item) => item.id === taskId)
  if (!task) {
    errorMessage.value = '找不到该笔重核任务，可能台账已被重置'
    return
  }
  editorSession.value = {
    caseId,
    taskId,
    mode,
    recordName: task.recordName,
    pair: task.pair,
    manuscript: task.manuscript,
    original: task.originalFragment,
    oldResult: task.oldResult,
  }
  editText.value = mode === 'review' ? task.qualifiedText ?? '' : task.oldResult ?? ''
  if (mode === 'edit') void nextTick(() => editorTextarea.value?.focus())
}

function switchEditorToReview() {
  if (editorSession.value) editorSession.value = { ...editorSession.value, mode: 'review' }
}

function openTaskByRow(row: EntryRow) {
  const location = taskLocOf(row)
  if (!location) return
  openEditor(location.caseItem.id, location.task.id, location.task.status === '已办结' ? 'review' : 'edit')
}

async function submitEditor() {
  const session = editorSession.value
  if (!session || busy.value) return
  busy.value = true
  editorError.value = ''
  try {
    const outcome = submitTaskRecheck(session.caseId, session.taskId, editText.value)
    if (!outcome.ok) {
      editorError.value = outcome.message
      refreshCases()
      return
    }
    refreshCases()
    await reload()
    notice.value = `「${outcome.task.recordName}」的重核已提交为可用普通文字，原稿与本次合格结果均可回查`
    editorSession.value = { ...session, mode: 'review' }
  } catch (error) {
    editorError.value = error instanceof Error ? error.message : '重核提交失败'
  } finally {
    busy.value = false
  }
}

function closeEditor() {
  editorSession.value = null
  editorError.value = ''
}

function backToCase() {
  const caseId = editorSession.value?.caseId
  closeEditor()
  if (caseId) caseDialogId.value = caseId
}

// ---------- 跨标签页同步与深链 ----------

function handleStorageReload() {
  void reload()
}

function applyRouteQuery() {
  const taskQuery = route.query.recheckTask
  if (typeof taskQuery === 'string' && meta.key === 'sanitize') {
    const location = findTaskById(taskQuery)
    if (location) openEditor(location.caseItem.id, location.task.id, location.task.status === '已办结' ? 'review' : 'edit')
  }
  const caseQuery = route.query.case
  if (typeof caseQuery === 'string' && meta.key === 'whitelist') {
    caseDialogId.value = caseQuery
  }
}

onMounted(() => {
  void reload()
  applyRouteQuery()
  window.addEventListener('storage', handleStorageReload)
})

onUnmounted(() => {
  window.removeEventListener('storage', handleStorageReload)
})
</script>
