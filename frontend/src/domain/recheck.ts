/**
 * 白名单停用 → 净化复核办理 领域逻辑。
 *
 * 业务主线（纸品稿 strong/title 场景）：
 * 1. 在白名单项上发起「停用」，按 稿件标识 + 许可签名（标签/属性对）
 *    分析受影响的已确认净化记录；
 * 2. 停用一条后，若本稿仍有「等效许可」（同稿件、同标签、同属性能力的
 *    在效白名单），关联的领用表/盘点表保持当前可用，不生成待核任务；
 * 3. 停用本稿最后一条同样的许可时，所有依赖该许可的记录（领用表、盘点表）
 *    进入同一次重核办理，每笔记录一个待核任务；
 * 4. 同稿的 strong/aria-label、其它稿件自己的 strong/title 都不算等效替代；
 * 5. 重核只能以纯文本编辑旧样式，提交的合格结果不得再生 strong 强调节点；
 * 6. 任务办结采用「新鲜读取 + 状态守卫」，两个净化页面并发办同一笔时
 *    只有第一笔生效，第二笔得到冲突回执，停用结果不会被旧页面写回。
 */
import type { EntryRow } from '@/data/types'
import { commitRows, readAllRowsFresh } from '@/data/local-store'
import { ALLOWED_TAGS } from './whitelist'

export const RECHECK_STORAGE_KEY = 'inject-filter-desk:recheck:v1'

/** 本次复核关注的强调标签与样式属性（strong/title、strong/aria-label 等）。 */
const EMPHASIS_TAGS = new Set(['strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark'])
const STYLE_ATTRS = new Set(['title', 'aria-label'])
const PAIR_NOTATION = /(strong|b|em)\s*[/／]\s*(aria-label|title)\b/gi
const TAG_OPEN_RE = /<\s*([a-zA-Z][a-zA-Z0-9-]*)([\s\S]*?)(?:\/\s*)?>/g
const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
const STRONG_NODE_RE = /<\s*(strong|b)\b[\s\S]*?<\s*\/\s*\1\s*>/i
const STRONG_TAG_RE = /<\s*\/?\s*(strong|b)\b[^>]*>/i

export type TaskStatus = '待核' | '已办结'
export type LinkDecision = 'kept-usable' | 'recheck'
export type CasePhase = 'kept' | 'all-pending' | 'one-pending' | 'done'

export interface CaseEvent {
  id: string
  at: string
  type: 'deactivate' | 'task-completed' | 'conflict'
  message: string
}

export interface RecheckTask {
  id: string
  /** 关联的净化记录 EntryRow.id */
  rowId: number
  /** 记录的业务名称，如「领用表」「盘点表」 */
  recordName: string
  manuscript: string
  /** 依赖的许可签名，如 strong/title */
  pair: string
  /** 原稿快照：净化记录的输入片段，全程保留不覆盖 */
  originalFragment: string
  /** 待核的旧样式快照：发起时的净化结果（含 strong 节点） */
  oldResult: string
  status: TaskStatus
  /** 本次合格结果（纯文本），办结后写入 */
  qualifiedText: string
  submittedAt: string
  updatedAt: string
  /** 乐观版本号，每次状态推进 +1 */
  revision: number
}

export interface CaseLink {
  rowId: number
  recordName: string
  manuscript: string
  pair: string
  decision: LinkDecision
  taskId?: string
  equivalentRowId?: number
  equivalentLabel?: string
  reason: string
}

export interface DeactivationInfo {
  rowId: number
  label: string
  signature: string
  manuscript: string
  stoppedAt: string
  operator: string
}

export interface RecheckCase {
  id: string
  code: string
  createdAt: string
  updatedAt: string
  deactivation: DeactivationInfo
  links: CaseLink[]
  tasks: RecheckTask[]
  events: CaseEvent[]
}

export interface RecheckLedger {
  version: 1
  cases: RecheckCase[]
}

export interface LicenseInfo {
  rowId: number
  manuscript: string
  tags: string[]
  attrs: string[]
  /** 结构化 + 文本记号推导出的许可签名对，如 strong/title */
  pairs: string[]
  signature: string
  active: boolean
  label: string
}

export interface StyleUses {
  tags: Set<string>
  pairs: Set<string>
}

export interface StopLink {
  rowId: number
  recordName: string
  manuscript: string
  pair: string
  decision: LinkDecision
  equivalentRowId?: number
  equivalentLabel?: string
  reason: string
  sanitizeRow: EntryRow
}

export interface StopAnalysis {
  target: LicenseInfo
  links: StopLink[]
  affected: StopLink[]
  kept: StopLink[]
}

export type SubmitOutcome =
  | { ok: true; case: RecheckCase; task: RecheckTask }
  | { ok: false; code: 'CONFLICT' | 'INVALID' | 'NOT_FOUND'; message: string; conflict?: boolean }

// ---------- 基础工具 ----------

export function nowIso(): string {
  return new Date().toISOString()
}

export function uid(prefix = 'id'): string {
  const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}-${rand}`
}

function todayCode(): string {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  return `${ymd}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function rowText(row: EntryRow): string {
  return Object.values(row).map((value) => String(value ?? '')).join('\n')
}

/** 从记录文本中识别业务表名（领用表 / 盘点表等）。 */
export function recordLabel(row: EntryRow): string {
  const text = rowText(row)
  for (const name of ['领用表', '盘点表']) {
    if (text.includes(name)) return name
  }
  const name = String(row['记录名称'] ?? row['表名'] ?? '').trim()
  if (name) return name
  const snippet = String(row['输入片段'] ?? row['净化结果'] ?? '').replace(/\s+/g, ' ').trim()
  return snippet ? snippet.slice(0, 18) : `净化记录#${row.id}`
}

function manuscriptOf(row: EntryRow): string {
  return String(row['稿件标识'] ?? '').trim()
}

/** 跨模块关联以「稿件标识」精确一致为准（白名单与净化记录共用该字段）。 */
function sameManuscript(record: EntryRow, manuscript: string): boolean {
  const key = manuscript.trim()
  return key !== '' && manuscriptOf(record) === key
}

function isActiveWhitelist(row: EntryRow): boolean {
  const status = String(row.status ?? '')
  return status !== '已撤回' && status !== '已停用' && row.deactivated !== true
}

// ---------- 片段样式依赖扫描 ----------

/** 扫描 HTML 片段中实际使用的强调标签与 标签/属性 对（如 strong/title）。 */
export function scanStyleUses(fragment: string): StyleUses {
  const tags = new Set<string>()
  const pairs = new Set<string>()
  if (!fragment) return { tags, pairs }
  for (const tagMatch of fragment.matchAll(TAG_OPEN_RE)) {
    const tag = tagMatch[1].toLowerCase()
    tags.add(tag)
    if (!EMPHASIS_TAGS.has(tag)) continue
    const attrText = tagMatch[2] ?? ''
    const attrs = new Set<string>()
    for (const attrMatch of attrText.matchAll(ATTR_RE)) {
      attrs.add(attrMatch[1].toLowerCase())
    }
    for (const attr of STYLE_ATTRS) {
      if (attrs.has(attr)) pairs.add(`${tag}/${attr}`)
    }
    if ([...attrs].some((a) => a.startsWith('aria-'))) {
      const ariaLabel = attrs.has('aria-label') ? 'aria-label' : [...attrs].find((a) => a.startsWith('aria-'))!
      pairs.add(`${tag}/${ariaLabel}`)
    }
  }
  // 文本记号（如备注里写的 strong/title）也作为依赖签名补充。
  for (const notation of fragment.matchAll(PAIR_NOTATION)) {
    pairs.add(`${notation[1].toLowerCase()}/${notation[2].toLowerCase()}`)
  }
  return { tags, pairs }
}

function recordPairs(row: EntryRow): Set<string> {
  // 只从真实片段（输入片段/净化结果）提取依赖签名；备注里的说明文字不参与匹配，
  // 避免「不算 strong/title 替代」这类解释性文本被误判为许可或依赖。
  return scanStyleUses(`${row['输入片段'] ?? ''}\n${row['净化结果'] ?? ''}`).pairs
}

// ---------- 白名单许可签名 ----------

function splitTokens(value: string): string[] {
  return value
    .split(/[/／,，、;；\s]+/)
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean)
}

/** 解析一条白名单项授予的标签/属性能力（以结构化字段为准）。 */
export function licenseInfo(row: EntryRow): LicenseInfo {
  const rowId = Number(row.id)
  const manuscript = manuscriptOf(row)
  const rawTag = String(row['标签名称'] ?? '').trim()
  const rawAttrs = String(row['允许属性'] ?? '').trim()

  const tags: string[] = []
  const attrs: string[] = []
  const explicitPairs = new Set<string>()

  // 形如「strong/title」的合并记号只在「标签名称」字段内识别：
  // 前段是标签，后段是样式属性。备注中的解释文字不算许可定义。
  const slash = rawTag.match(/^([a-z][a-z0-9-]*)\s*[/／]\s*([a-z][a-z0-9-]*)$/i)
  if (slash) {
    tags.push(slash[1].toLowerCase())
    const tail = slash[2].toLowerCase()
    if (STYLE_ATTRS.has(tail) || tail.startsWith('aria-') || tail === 'title') {
      attrs.push(tail)
      explicitPairs.add(`${slash[1].toLowerCase()}/${tail}`)
    } else {
      tags.push(tail)
    }
  } else {
    for (const token of splitTokens(rawTag)) {
      if (ALLOWED_TAGS.includes(token) || /^[a-z][a-z0-9-]*$/.test(token)) tags.push(token)
    }
  }
  for (const token of splitTokens(rawAttrs)) {
    if (!attrs.includes(token)) attrs.push(token)
  }

  // 结构化推导出的 标签/样式属性 对。
  const structuredPairs = new Set<string>()
  for (const tag of tags) {
    for (const attr of attrs) {
      if (STYLE_ATTRS.has(attr) || attr.startsWith('aria-')) {
        const concreteAttr = attr === 'aria-*' ? 'aria-label' : attr
        structuredPairs.add(`${tag}/${concreteAttr}`)
      }
    }
    if (attrs.some((a) => a === 'aria-*')) structuredPairs.add(`${tag}/aria-label`)
  }

  const pairs = new Set<string>([...explicitPairs, ...structuredPairs])
  const signature = [...pairs].find((p) => p.startsWith('strong/')) ?? (tags[0] && attrs.length ? `${tags[0]}/${attrs[0]}` : tags[0] ?? `白名单#${rowId}`)
  const label = rawTag || `白名单#${rowId}`
  return { rowId, manuscript, tags: [...new Set(tags)], attrs: [...new Set(attrs)], pairs: [...pairs], signature, active: isActiveWhitelist(row), label }
}

/** 一条许可是否覆盖某个 标签/属性 对（支持 aria-* 通配）。 */
export function licenseCoversPair(lic: LicenseInfo, pair: string): boolean {
  const [tag, attr] = pair.split('/')
  if (!tag || !attr) return false
  if (!lic.tags.includes(tag)) return false
  return lic.attrs.some((granted) => {
    if (granted === attr) return true
    if (granted === 'aria-*' && attr.startsWith('aria-')) return true
    if (granted === 'data-*' && attr.startsWith('data-')) return true
    return false
  }) || lic.pairs.includes(pair)
}

export function licenseLabel(lic: LicenseInfo): string {
  const attrPart = lic.attrs.filter((a) => STYLE_ATTRS.has(a) || a.startsWith('aria-')).join(',')
  return attrPart ? `${lic.tags.join(',')}（${lic.attrs.join(',')}）` : lic.label
}

// ---------- 停用影响分析（纯计算） ----------

export interface EntryBundle {
  whitelist: EntryRow[]
  sanitize: EntryRow[]
}

/**
 * 计算停用 targetRowId 这条许可的影响：
 * 对同稿件、仍「已确认」且实际使用该许可签名的净化记录，
 * 检查是否还有等效在效许可；有则保持可用，无则进入本次重核。
 */
export function analyzeStop(bundle: EntryBundle, targetRowId: number): StopAnalysis {
  const targetRow = bundle.whitelist.find((row) => Number(row.id) === targetRowId)
  if (!targetRow) throw new Error(`没有找到编号为 ${targetRowId} 的白名单项`)
  const target = licenseInfo(targetRow)
  const activeLicenses = bundle.whitelist.filter(isActiveWhitelist).map(licenseInfo)

  const links: StopLink[] = []
  for (const record of bundle.sanitize) {
    if (String(record.status ?? '') !== '已确认') continue
    if (!sameManuscript(record, target.manuscript)) continue
    const usedPairs = recordPairs(record)
    // 只处理确实依靠被停许可签名的旧样式结果。
    const relevantPairs = [...usedPairs].filter((pair) => licenseCoversPair(target, pair) || target.pairs.includes(pair))
    if (relevantPairs.length === 0) continue
    const name = recordLabel(record)
    for (const pair of relevantPairs) {
      const equivalent = activeLicenses.find(
        (lic) => lic.rowId !== target.rowId && lic.manuscript === target.manuscript && licenseCoversPair(lic, pair),
      )
      if (equivalent) {
        links.push({
          rowId: Number(record.id), recordName: name, manuscript: target.manuscript, pair,
          decision: 'kept-usable', equivalentRowId: equivalent.rowId, equivalentLabel: equivalent.signature,
          reason: `本稿仍有等效许可「${equivalent.signature}」（白名单#${equivalent.rowId}），该记录保持当前可用`,
          sanitizeRow: record,
        })
      } else {
        links.push({
          rowId: Number(record.id), recordName: name, manuscript: target.manuscript, pair,
          decision: 'recheck',
          reason: `本稿最后一条「${pair}」同样许可停用，${name}进入本次净化复核`,
          sanitizeRow: record,
        })
      }
    }
  }

  // 同一记录可能因多对属性产生多条链接，UI 以记录为单位合并展示。
  const affected = links.filter((link) => link.decision === 'recheck')
  const kept = links.filter((link) => link.decision === 'kept-usable')
  return { target, links, affected, kept }
}

/** 供停用确认弹窗实时预览（读取 localStorage 最新数据）。 */
export function previewDeactivation(rowId: number): StopAnalysis {
  const map = readAllRowsFresh()
  return analyzeStop({ whitelist: map.whitelist ?? [], sanitize: map.sanitize ?? [] }, rowId)
}

// ---------- 复核台账持久化（每次操作新鲜读取，跨页冲突可判定） ----------

export function readRecheckLedger(): RecheckLedger {
  if (typeof localStorage === 'undefined') return { version: 1, cases: [] }
  const raw = localStorage.getItem(RECHECK_STORAGE_KEY)
  if (!raw) return { version: 1, cases: [] }
  try {
    const parsed = JSON.parse(raw) as Partial<RecheckLedger>
    if (parsed?.version === 1 && Array.isArray(parsed.cases)) return { version: 1, cases: parsed.cases }
  } catch {
    // 台账损坏时按空台账处理，避免阻塞办理。
  }
  return { version: 1, cases: [] }
}

function writeRecheckLedger(ledger: RecheckLedger): void {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(RECHECK_STORAGE_KEY, JSON.stringify(ledger))
}

export function listCases(): RecheckCase[] {
  return readRecheckLedger().cases
}

export function getCase(caseId: string): RecheckCase | undefined {
  return readRecheckLedger().cases.find((item) => item.id === caseId)
}

/** 某条白名单停用办理对应的最新案件（「重新打开原停用办理」用）。 */
export function caseForWhitelistRow(rowId: number): RecheckCase | undefined {
  const cases = readRecheckLedger().cases
  return [...cases].reverse().find((item) => item.deactivation.rowId === rowId)
}

export interface TaskLocation {
  caseItem: RecheckCase
  task: RecheckTask
}

/** 按净化记录 id 找最新的重核任务。 */
export function latestTaskForSanitizeRow(rowId: number): TaskLocation | undefined {
  const cases = readRecheckLedger().cases
  for (let i = cases.length - 1; i >= 0; i--) {
    const task = [...cases[i].tasks].reverse().find((item) => item.rowId === rowId)
    if (task) return { caseItem: cases[i], task }
  }
  return undefined
}

export function resetRecheckLedger(): void {
  writeRecheckLedger({ version: 1, cases: [] })
}

// ---------- 发起停用办理 ----------

export interface DeactivateResult {
  ok: true
  case: RecheckCase
  reused: boolean
  summary: string
}

/**
 * 由白名单项发起停用，并按影响分析创建本次净化复核办理。
 * 同一白名单行重复发起时返回原办理，不重复建案、不重复改状态。
 */
export function deactivateWhitelistRow(rowId: number, operator = '工作台编辑'): DeactivateResult {
  const map = readAllRowsFresh()
  const whitelistRows = map.whitelist ?? []
  const index = whitelistRows.findIndex((row) => Number(row.id) === rowId)
  if (index < 0) throw new Error(`没有找到编号为 ${rowId} 的白名单项`)
  const targetRow = whitelistRows[index]

  const wasStopped =
    String(targetRow.status ?? '') === '已停用' ||
    String(targetRow.status ?? '') === '已撤回' ||
    targetRow.deactivated === true
  if (wasStopped) {
    const existing = caseForWhitelistRow(rowId)
    if (existing) return { ok: true, case: existing, reused: true, summary: `该许可已停用，已打开原停用办理 ${existing.code}` }
    // 许可此前已被停用（例如沿用旧「撤回记录」）但尚未发起复核：补建本次办理，
    // 只登记关联，绝不把已经处理的停用改回已确认。
  }

  const analysis = analyzeStop({ whitelist: whitelistRows, sanitize: map.sanitize ?? [] }, rowId)
  const now = nowIso()
  const code = `HF-${todayCode()}`
  const caseId = uid('rc')
  const target = analysis.target

  const tasks: RecheckTask[] = analysis.affected.map((link) => {
    const source = link.sanitizeRow
    return {
      id: uid('task'),
      rowId: link.rowId,
      recordName: link.recordName,
      manuscript: link.manuscript,
      pair: link.pair,
      originalFragment: String(source['输入片段'] ?? ''),
      oldResult: String(source['净化结果'] ?? ''),
      status: '待核',
      qualifiedText: '',
      submittedAt: '',
      updatedAt: now,
      revision: 1,
    }
  })

  const links: CaseLink[] = analysis.links.map((link) => {
    const task = tasks.find((taskItem) => taskItem.rowId === link.rowId && taskItem.pair === link.pair)
    return {
      rowId: link.rowId,
      recordName: link.recordName,
      manuscript: link.manuscript,
      pair: link.pair,
      decision: link.decision,
      taskId: task?.id,
      equivalentRowId: link.equivalentRowId,
      equivalentLabel: link.equivalentLabel,
      reason: link.reason,
    }
  })

  const eventMessage = tasks.length
    ? `停用「${target.signature}」许可，本稿最后一条同样许可失效，发起 ${tasks.length} 笔净化重核：${tasks.map((t) => t.recordName).join('、')}`
    : `停用「${target.signature}」许可；本稿仍有等效许可，关联记录保持当前可用`

  const caseItem: RecheckCase = {
    id: caseId,
    code,
    createdAt: now,
    updatedAt: now,
    deactivation: {
      rowId,
      label: licenseLabel(target),
      signature: target.signature,
      manuscript: target.manuscript,
      stoppedAt: wasStopped && targetRow.deactivatedAt ? String(targetRow.deactivatedAt) : now,
      operator,
    },
    links,
    tasks,
    events: [{ id: uid('evt'), at: now, type: 'deactivate', message: eventMessage }],
  }

  // 1) 白名单行落为「已停用」（不允许后续旧页面把它写回已确认）。
  //    若该行此前已经停用，只补登记办理编号，保留原停用状态与时刻。
  whitelistRows[index] = wasStopped
    ? { ...targetRow, deactivationCaseId: caseId, deactivationCode: code }
    : {
        ...targetRow,
        status: '已停用',
        pending: false,
        abnormal: true,
        deactivated: true,
        deactivatedAt: now,
        deactivationCaseId: caseId,
        deactivationCode: code,
      }
  commitRows('whitelist', whitelistRows)

  // 2) 净化记录盖上待核标记（原稿字段不动，合格结果在办结时才更新）。
  const sanitizeRows = map.sanitize ?? []
  for (const task of tasks) {
    const recordIndex = sanitizeRows.findIndex((row) => Number(row.id) === task.rowId)
    if (recordIndex >= 0) {
      sanitizeRows[recordIndex] = {
        ...sanitizeRows[recordIndex],
        recheckCaseId: caseId,
        recheckTaskId: task.id,
        recheckState: '待核',
        recheckRound: code,
      }
    }
  }
  if (tasks.length) commitRows('sanitize', sanitizeRows)

  // 3) 复核台账单独落盘（独立键，跨页新鲜读取）。
  const ledger = readRecheckLedger()
  ledger.cases.unshift(caseItem)
  writeRecheckLedger(ledger)

  const summary = tasks.length
    ? `已停用最后一条「${target.signature}」许可，办理 ${code} 已安排 ${tasks.map((t) => `「${t.recordName}」`).join('、')} 进入本次重核`
    : `已停用「${target.signature}」许可；本稿仍有等效许可，领用表、盘点表两笔保持当前可用`
  return { ok: true, case: caseItem, reused: false, summary }
}

// ---------- 提交单笔重核（跨页冲突守卫） ----------

/** 校验重核文本：必须是普通文字，不能携带 strong/b 强调节点。 */
export function validateRecheckText(rawText: string): string | null {
  const text = rawText.trim()
  if (!text) return '重核后的普通文字不能为空'
  if (text.length > 5000) return '重核文字过长（不超过 5000 字符）'
  if (STRONG_NODE_RE.test(text) || STRONG_TAG_RE.test(text)) {
    return '合格结果只能是可用普通文字，不能保留 strong 强调节点标签，请把旧样式改成纯文本后提交'
  }
  return null
}

export function submitTaskRecheck(caseId: string, taskId: string, rawText: string): SubmitOutcome {
  const invalid = validateRecheckText(rawText)
  if (invalid) return { ok: false, code: 'INVALID', message: invalid }

  const text = rawText.trim()
  const ledger = readRecheckLedger()
  const caseItem = ledger.cases.find((item) => item.id === caseId)
  if (!caseItem) return { ok: false, code: 'NOT_FOUND', message: '找不到原停用办理，可能台账已被清除' }
  const task = caseItem.tasks.find((item) => item.id === taskId)
  if (!task) return { ok: false, code: 'NOT_FOUND', message: '找不到该笔关联记录的重核任务' }

  // 关键冲突判定：另一页面/另一办理已经办结同一笔时，本次提交失效。
  if (task.status === '已办结') {
    const conflictMessage = `两次办理发生冲突：「${task.recordName}」已在另一个净化办理页面完成第一笔办结，本页提交未生效；同一笔${task.recordName}只能有一笔办结，其它关联记录仍单独待办`
    caseItem.events.push({ id: uid('evt'), at: nowIso(), type: 'conflict', message: conflictMessage })
    writeRecheckLedger(ledger)
    return { ok: false, code: 'CONFLICT', conflict: true, message: conflictMessage }
  }

  const now = nowIso()
  task.status = '已办结'
  task.qualifiedText = text
  task.submittedAt = now
  task.updatedAt = now
  task.revision += 1
  caseItem.updatedAt = now
  const link = caseItem.links.find((item) => item.taskId === task.id)
  if (link) link.decision = 'recheck' // 任务态以 tasks 为准，链接保留来源判定
  caseItem.events.push({ id: uid('evt'), at: now, type: 'task-completed', message: `「${task.recordName}」重核提交为可用普通文字（${text.length} 字）` })
  writeRecheckLedger(ledger)

  // 把本次合格结果写回净化记录的「净化结果」字段；「输入片段」原稿保持不动。
  const map = readAllRowsFresh()
  const sanitizeRows = map.sanitize ?? []
  const recordIndex = sanitizeRows.findIndex((row) => Number(row.id) === task.rowId)
  if (recordIndex >= 0) {
    sanitizeRows[recordIndex] = {
      ...sanitizeRows[recordIndex],
      净化结果: text,
      status: '已确认',
      pending: false,
      abnormal: false,
      recheckState: '已办结',
      recheckQualifiedResult: text,
      recheckCompletedAt: now,
      recheckCaseId: caseId,
      recheckTaskId: taskId,
    }
    commitRows('sanitize', sanitizeRows)
  }

  return { ok: true, case: clone(caseItem), task: clone(task) }
}

// ---------- 办理进度视图 ----------

export interface CaseProgress {
  total: number
  done: number
  pending: number
  phase: CasePhase
  /** 可直接展示的进度标题，包含题目要求的三种原话状态。 */
  headline: string
  detail: string
  pendingNames: string[]
  doneNames: string[]
}

export function caseProgress(caseItem: RecheckCase): CaseProgress {
  const tasks = caseItem.tasks
  const doneTasks = tasks.filter((task) => task.status === '已办结')
  const pendingTasks = tasks.filter((task) => task.status === '待核')
  const doneNames = doneTasks.map((task) => task.recordName)
  const pendingNames = pendingTasks.map((task) => task.recordName)

  if (tasks.length === 0) {
    return {
      total: 0, done: 0, pending: 0, phase: 'kept',
      headline: '等效许可仍在，关联记录保持当前可用',
      detail: caseItem.links.map((link) => `${link.recordName}：${link.reason}`).join('；') || '本次停用没有需要重核的关联记录',
      pendingNames, doneNames,
    }
  }
  if (doneTasks.length === 0) {
    return {
      total: tasks.length, done: 0, pending: tasks.length, phase: 'all-pending',
      headline: '停用仍在走这两笔复核',
      detail: `待核：${pendingNames.join('、')}`,
      pendingNames, doneNames,
    }
  }
  if (pendingTasks.length === 1) {
    return {
      total: tasks.length, done: doneTasks.length, pending: 1, phase: 'one-pending',
      headline: '仍有一笔待核',
      detail: `已办结：${doneNames.join('、')}；待核：${pendingNames.join('、')}`,
      pendingNames, doneNames,
    }
  }
  return {
    total: tasks.length, done: doneTasks.length, pending: 0, phase: 'done',
    headline: '两笔复核均已办结',
    detail: `已办结：${doneNames.join('、')}；停用办理闭环，白名单许可保持已停用`,
    pendingNames, doneNames,
  }
}

/** 工作台/控制台顶部的待核任务总数（跨所有办理）。 */
export function pendingTaskCount(cases: RecheckCase[] = listCases()): number {
  return cases.reduce((sum, item) => sum + item.tasks.filter((task) => task.status === '待核').length, 0)
}
