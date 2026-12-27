/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

// 旧宿主不返回 idleMinutesByPlugin，不提交它不认识的字段。
type IdleOverride = { mode: 'plugin' } | { mode: 'custom'; idleMinutes: number }
export interface PluginIdleDraft {
  id: string
  mode: 'global' | 'plugin' | 'custom'
  factory: number | null
  keepFactory: boolean
  custom: string
}

export interface HibernationPluginState {
  id: string
  eligible?: boolean
  pluginIdleMinutes?: number | null
  reason?: string
  state?: 'running' | 'sleeping' | 'waking' | 'sleeping-pending' | 'inactive' | string
  rssBytes?: number
}

export interface HibernationSnapshot {
  revision: string
  enabled: boolean
  idleMinutes: number
  alwaysOn: string[]
  idleMinutesByPlugin?: Record<string, IdleOverride>
  plugins: HibernationPluginState[]
}

export function hibernationMemoryLabel(plugin: HibernationPluginState | undefined | null): string {
  if (plugin?.state === 'sleeping') return '内存已释放'
  if (plugin?.state === 'inactive') return '内存 —'
  if (!Number.isFinite(plugin?.rssBytes) || (plugin?.rssBytes ?? 0) <= 0) return '内存暂无数据'
  return '内存 ' + ((plugin!.rssBytes!) / 1048576).toFixed(1) + ' MiB'
}

export function hibernationStateLabel(plugin: HibernationPluginState | undefined | null, fallback: string): string {
  const labels: Record<string, string> = {
    sleeping: '休眠中',
    waking: '唤醒中',
    'sleeping-pending': '正在休眠',
  }
  return (plugin?.state && labels[plugin.state]) || fallback
}

export function validIdleMinutes(value: string | number): number | null {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 1440 ? n : null
}

export function pluginIdleDrafts(data: HibernationSnapshot): PluginIdleDraft[] {
  return data.plugins.filter((p) => p.eligible).map((p) => {
    const override = data.idleMinutesByPlugin?.[p.id]
    return {
      id: p.id,
      mode: override?.mode ?? 'global',
      factory: validIdleMinutes(p.pluginIdleMinutes ?? ''),
      keepFactory: override?.mode === 'plugin',
      custom: override?.mode === 'custom' ? String(override.idleMinutes) : '',
    }
  })
}

export function displayedIdleMinutes(row: PluginIdleDraft, global: string) {
  if (row.mode === 'custom') return row.custom
  return row.mode === 'plugin' && row.factory !== null ? String(row.factory) : global
}

export function buildHibernationSavePayload(
  data: HibernationSnapshot, enabled: boolean, idleMinutes: number, selectedIds: string[], edits?: PluginIdleDraft[],
) {
  const editable = new Set(data.plugins.filter((p) => p.eligible).map((p) => p.id))
  // 未安装/不可编辑的插件保留原有常驻偏好；可编辑的按当前勾选覆盖。
  const alwaysOn = data.alwaysOn.filter((id) => !editable.has(id))
  for (const id of selectedIds) if (editable.has(id) && !alwaysOn.includes(id)) alwaysOn.push(id)
  const payload = { revision: data.revision, enabled, idleMinutes, alwaysOn }
  if (!data.idleMinutesByPlugin || !edits) return payload
  // 搜索只影响显示。保留不可编辑或不在清单中的插件偏好。
  const overrides = { ...data.idleMinutesByPlugin }
  for (const row of edits) {
    if (!editable.has(row.id)) continue
    if (row.mode === 'global') delete overrides[row.id]
    else if (row.mode === 'plugin') overrides[row.id] = { mode: 'plugin' }
    else {
      const minutes = validIdleMinutes(row.custom)
      if (minutes === null) throw new Error(row.id + ' 的闲置时间需为 1–1440 之间的整数分钟。')
      overrides[row.id] = { mode: 'custom', idleMinutes: minutes }
    }
  }
  return { ...payload, idleMinutesByPlugin: overrides }
}
