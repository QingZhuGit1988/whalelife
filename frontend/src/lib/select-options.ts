/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

type NamedItem = { id: string; name?: string }

export function namedOptions(items: readonly NamedItem[]) {
  return items.map(({ id, name }) => ({
    value: id,
    label: name || id,
    detail: name && name !== id ? id : '',
  }))
}

export function modelSelectOptions<T extends NamedItem & { model?: string }>(
  available: readonly T[],
  eligible: (model: T) => boolean,
  fallback?: string,
  unavailable = '当前不可用',
) {
  const names = new Set<string>()
  const repeated = new Set<string>()
  for (const model of available) {
    const name = model.name || model.id
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  const options = available.map((model) => {
    const name = model.name || model.id
    // 显示名常常就是实际模型名。只有同名选项才额外显示配置 ID。
    const details = new Set<string>([model.model || ''])
    if (repeated.has(name)) details.add(model.id)
    details.delete(name)
    return {
      value: model.id,
      label: name + (eligible(model) ? '' : '（' + unavailable + '）'),
      detail: [...details].filter(Boolean).join(' · '),
    }
  })
  return fallback ? [{ value: '', label: fallback }, ...options] : options
}
