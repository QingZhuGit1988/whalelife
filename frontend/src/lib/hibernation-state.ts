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

// GET 与 POST 均返回完整快照。请求共用序号，不能让迟到的保存回执盖掉后来读到的状态。
let snapshotSeq = 0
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
  // 后续刷新失败时，按钮仍能显示此次落盘结果。缺少有效回执则不再展示保存前的开关值。
  if (seq === snapshotSeq && !acceptSnapshot(saved)) sharedHibernation.data = null
}

export async function refreshHibernationState(): Promise<HibernationSnapshot | null> {
  const seq = ++snapshotSeq
  try {
    const data = await api<HibernationSnapshot>('/api/plugin-hibernation')
    return seq === snapshotSeq ? acceptSnapshot(data) : null
  } catch (err: any) {
    if (seq === snapshotSeq && err?.status === 404) {
      sharedHibernation.supported = false
      sharedHibernation.loaded = true
    }
    return null
  }
}

export function hibernationPluginOf(id: string): HibernationPluginState | undefined {
  return sharedHibernation.data?.plugins.find((p) => p.id === id)
}
