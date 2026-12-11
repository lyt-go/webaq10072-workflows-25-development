import { onMounted, onUnmounted, ref } from 'vue'
import { storageKey } from '@/data/local-store'
import { listCases, type RecheckCase } from '@/domain/recheck'

/**
 * 复核台账的响应式入口：
 * - 所有写操作都在 domain/recheck 内新鲜读取 localStorage；
 * - 监听 storage 事件，另一个标签页办结同一笔后本页即时刷新，
 *   弹窗内再次提交会被领域层的状态守卫判为冲突。
 */
export function useRecheck() {
  const cases = ref<RecheckCase[]>([])
  const version = ref(0)

  function refresh(): void {
    cases.value = listCases()
    version.value += 1
  }

  function handleStorage(event: StorageEvent): void {
    if (!event.key || event.key === storageKey() || event.key === 'inject-filter-desk:recheck:v1') {
      refresh()
    }
  }

  onMounted(() => {
    refresh()
    window.addEventListener('storage', handleStorage)
  })
  onUnmounted(() => {
    window.removeEventListener('storage', handleStorage)
  })

  return { cases, version, refresh }
}
