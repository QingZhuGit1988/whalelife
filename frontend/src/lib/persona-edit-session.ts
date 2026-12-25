/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */

import { ref } from 'vue'
import { decodeEditDrafts, EDIT_DRAFT_KEY, encodeEditDrafts } from './persona-edit-cache'
import {
  createPersonaSaveOutcome,
  sharedPersonaDrafts as drafts,
  sharedPersonaSaveOutcomes as outcomes,
  sharedPersonaSelection as selection,
} from './persona-drafts'
import { markPersonaEditing } from './persona-transfer'

export const draftStorageFailed = ref(false)
let leavingForLegacy = false

export function discardOnConsoleSwitch() {
  leavingForLegacy = true
}

function restore() {
  const raw = sessionStorage.getItem(EDIT_DRAFT_KEY)
  if (!raw) return
  sessionStorage.removeItem(EDIT_DRAFT_KEY)
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  if (navigation?.type !== 'reload') return
  const { rows, selected } = decodeEditDrafts(raw)
  for (const { id, draft, review, observed } of rows) {
    drafts.set(id, draft)
    markPersonaEditing(id, true)
    if (review || observed) {
      const state = createPersonaSaveOutcome()
      state.id = id
      state.reviewFields = review
      if (review) state.failure = '上次保存结果未确认。请核对名称和模型后再保存。'
      if (observed) state.interrupted = { name: observed.name, model: observed.model || null, prompt: draft.prompt }
      outcomes[id] = state
    }
  }
  if (drafts.size) selection.id = selected
}

// 页面显示期间不留明文副本，避免 window.open 连同 sessionStorage 一起复制正文。
// 离开前先检查可用容量。用户取消离开时仍保留内存草稿。
function backup(checkOnly: boolean) {
  if (!drafts.size || leavingForLegacy) return
  try {
    const data = encodeEditDrafts(drafts, outcomes, selection.id)
    if (!data) return
    sessionStorage.setItem(EDIT_DRAFT_KEY, data)
    if (checkOnly) sessionStorage.removeItem(EDIT_DRAFT_KEY)
    draftStorageFailed.value = false
  } catch {
    draftStorageFailed.value = true
    try { sessionStorage.removeItem(EDIT_DRAFT_KEY) } catch { /* 存储不可用 */ }
  }
}

export function installPersonaEditSession() {
  try { restore() } catch { draftStorageFailed.value = true }
  window.addEventListener('beforeunload', event => {
    if (!drafts.size || leavingForLegacy) return
    backup(true)
    if (draftStorageFailed.value) {
      event.preventDefault()
      event.returnValue = true
    }
  })
  window.addEventListener('pagehide', event => {
    if (!event.persisted) backup(false)
  })
  window.addEventListener('pageshow', () => { leavingForLegacy = false })
}
