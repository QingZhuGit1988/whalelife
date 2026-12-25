/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { reactive } from 'vue'
import { api, post } from '@/lib/api'
import { validIdleMinutes, type buildHibernationSavePayload, type HibernationPluginState, type HibernationSnapshot } from '@/lib/plugin-hibernation'

// 插件页与休眠弹窗共享的进程内存/休眠状态快照：
export const sharedHibernation = reactive<{ data: HibernationSnapshot | null; loaded: boolean; supported: boolean }>({
  data: null,
  loaded: false,
  supported: true,
})

// 弹窗读取只接收最近一次请求。保存回执只让位给后来已确认的状态，失败的 GET 不算新快照。
let snapshotSeq = 0
let appliedSeq = 0
function acceptSnapshot(data: HibernationSnapshot): HibernationSnapshot | null {
  if (!data?.revision || typeof data.enabled !== 'boolean' ||
      validIdleMinutes(data.idleMinutes) === null || !Array.isArray(data.alwaysOn) || !Array.isArray(data.plugins)) return null
  sharedHibernation.data = data
  sharedHibernation.loaded = true
  sharedHibernation.supported = true
  return data
}

export async function saveHibernationState(payload: ReturnType<typeof buildHibernationSavePayload>) {
  const seq = ++snapshotSeq
  const saved = await post<HibernationSnapshot>('/api/plugin-hibernation', payload)
  if (seq <= appliedSeq) return
  appliedSeq = seq
  // 后续刷新失败时，按钮仍能显示此次落盘结果。缺少有效回执则不再展示保存前的开关值。
  if (!acceptSnapshot(saved)) sharedHibernation.data = null
}

export async function refreshHibernationState(): Promise<HibernationSnapshot | null> {
  const seq = ++snapshotSeq
  try {
    const data = await api<HibernationSnapshot>('/api/plugin-hibernation')
    if (seq !== snapshotSeq) return null
    const snapshot = acceptSnapshot(data)
    if (snapshot) appliedSeq = seq
    return snapshot
  } catch (err: any) {
    if (seq === snapshotSeq && err?.status === 404) {
      appliedSeq = seq
      sharedHibernation.supported = false
      sharedHibernation.loaded = true
    }
    return null
  }
}

export function hibernationPluginOf(id: string): HibernationPluginState | undefined {
  return sharedHibernation.data?.plugins.find((p) => p.id === id)
}
