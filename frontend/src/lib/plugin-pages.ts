/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
export type PluginPageEntry = {
  owner: string
  path: string
  title?: string
  name?: string
  settings?: boolean
  navigation?: boolean
}

// 概览快捷入口与插件管理共用同一选择顺序。父子插件的页面按完整 owner 区分。
export function primaryPluginPage(pages: PluginPageEntry[], pluginId: string) {
  if (!pluginId) return null
  const own = pages.filter(page => page?.owner === pluginId && typeof page.path === 'string' && page.path.startsWith('/plugins/'))
  return own.find(page => page.settings) ?? own.find(page => page.navigation) ?? own[0] ?? null
}

export function pageHash(path: string) {
  return '#extension:' + encodeURIComponent(path)
}
