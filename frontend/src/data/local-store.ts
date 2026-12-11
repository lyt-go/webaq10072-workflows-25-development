import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'inject-filter-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function seedFallback(): Record<string, EntryRow[]> {
  return clone(SEED_ROWS)
}

function mergeWithSeed(parsed: Record<string, EntryRow[]>): Record<string, EntryRow[]> {
  return { ...seedFallback(), ...parsed }
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = seedFallback()
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return mergeWithSeed(parsed)
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  // 以 localStorage 中的最新整表为底再合并当前模块，避免其它标签页的
  // 办理结果被本页持有的旧缓存整段覆盖（跨页冲突的最后一道落盘保护）。
  const next = { ...readAllRowsFresh(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

/** 绕过模块内缓存，直接读取 localStorage 中最新的全量记录（与播种数据合并）。 */
export function readAllRowsFresh(): Record<string, EntryRow[]> {
  if (typeof window === 'undefined' || !window.localStorage) {
    return seedFallback()
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return seedFallback()
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return mergeWithSeed(parsed)
  } catch {
    return seedFallback()
  }
}

/** 新鲜读取某个模块的行。 */
export function readRowsFresh(key: string): EntryRow[] {
  return readAllRowsFresh()[key] ?? []
}

/** 以新鲜全量表为底提交单个模块，并同步本页缓存。 */
export function commitRows(key: string, rows: EntryRow[]): void {
  saveRows(key, rows)
}

/** 让本页缓存与 localStorage 对齐（收到其它标签页 storage 事件后可调用）。 */
export function refreshRowCache(): Record<string, EntryRow[]> {
  cache = readAllRowsFresh()
  return cache
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
