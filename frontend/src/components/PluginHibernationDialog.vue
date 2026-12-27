<!--
  Copyright (c) 2026 iinukami and contributors.
  SPDX-License-Identifier: AGPL-3.0-only
  Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
-->
<script setup vapor lang="ts">
import { computed, onUnmounted, reactive, ref, shallowRef } from 'vue'
import Button from '@/components/ui/Button.vue'
import Input from '@/components/ui/Input.vue'
import Icon from '@/components/ui/Icon.vue'
import Select from '@/components/ui/Select.vue'
import {
  buildHibernationSavePayload, displayedIdleMinutes, pluginIdleDrafts, validIdleMinutes,
  type HibernationSnapshot, type PluginIdleDraft,
} from '@/lib/plugin-hibernation'
import { refreshHibernationState, saveHibernationState, sharedHibernation } from '@/lib/hibernation-state'

const props = defineProps<{ status?: any }>()
const emit = defineEmits<{ (event: 'saved'): void }>()

const open = ref(false)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const draft = reactive({ enabled: false, idleMinutes: '5', alwaysOn: new Set<string>() })

const names = computed(() => {
  const map = new Map<string, string>()
  for (const p of props.status?.plugins || []) map.set(String(p.id), String(p.name || p.id))
  return map
})

// 表单、可编辑范围和提交版本来自同一次读取。列表刷新不能替换这份基准。
const base = shallowRef<HibernationSnapshot | null>(null)
const idleRows = ref<PluginIdleDraft[]>([])
const search = ref('')
const submitted = ref(false)
const validationError = computed(() => {
  if (!submitted.value) return ''
  if (validIdleMinutes(draft.idleMinutes) === null) return '闲置时间请填写 1–1440 之间的整数分钟。'
  const invalid = idleRows.value.find((row) => row.mode === 'custom' && validIdleMinutes(row.custom) === null)
  return invalid ? invalid.id + ' 的闲置时间需为 1–1440 之间的整数分钟。' : ''
})
const visibleRows = computed(() => {
  const query = search.value.trim().toLowerCase()
  if (!query) return idleRows.value
  return idleRows.value.filter(({ id }) => [id, names.value.get(id) || ''].some((label) => label.toLowerCase().includes(query)))
})

function idleOptions(row: PluginIdleDraft) {
  const options = [{ value: 'global', label: '跟随全局' }]
  // 已选择出厂默认的插件以后可能暂时缺少声明，保留原偏好并显示实际采用的分钟数。
  if (row.factory !== null || row.keepFactory) {
    options.push({ value: 'plugin', label: row.factory === null ? '出厂默认（暂用全局）' : '出厂默认' })
  }
  options.push({ value: 'custom', label: '自定义' })
  return options
}

function changeMode(row: PluginIdleDraft, mode: string) {
  if (mode !== 'global' && mode !== 'plugin' && mode !== 'custom') return
  if (mode === 'custom' && !row.custom) row.custom = displayedIdleMinutes(row, draft.idleMinutes)
  row.mode = mode
}
const unavailablePlugins = computed(() => (base.value?.plugins || []).filter((p) => !p.eligible))
const showUnavailable = ref(false)

function toggleAlwaysOn(id: string, checked: boolean) {
  if (checked) draft.alwaysOn.add(id)
  else draft.alwaysOn.delete(id)
}

let loadSeq = 0
async function loadForDialog() {
  const seq = ++loadSeq
  base.value = null
  loading.value = true
  error.value = ''
  const snap = await refreshHibernationState()
  if (seq !== loadSeq || !open.value) return
  loading.value = false
  if (!snap) {
    error.value = '无法读取插件休眠设置，请检查宿主版本或稍后重试。'
    return
  }
  submitted.value = false
  draft.enabled = snap.enabled
  draft.idleMinutes = String(snap.idleMinutes)
  draft.alwaysOn = new Set(snap.alwaysOn)
  idleRows.value = pluginIdleDrafts(snap)
  search.value = ''
  base.value = snap
}

async function openDialog() {
  if (open.value) return
  open.value = true
  showUnavailable.value = false
  await loadForDialog()
}

onUnmounted(() => { loadSeq++ })

async function save() {
  if (!open.value || !base.value || saving.value) return
  submitted.value = true
  error.value = ''
  const idle = validIdleMinutes(draft.idleMinutes)
  if (idle === null || validationError.value) {
    search.value = ''
    return
  }
  saving.value = true
  try {
    const payload = buildHibernationSavePayload(base.value, draft.enabled, idle, [...draft.alwaysOn], idleRows.value)
    await saveHibernationState(payload)
    open.value = false
    emit('saved')
  } catch (err: any) {
    error.value = String(err?.message ?? '保存失败')
    search.value = ''
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Button
    v-if="sharedHibernation.supported"
    id="plugin-hibernation-open"
    variant="outline"
    size="sm"
    aria-haspopup="dialog"
    :disabled="!sharedHibernation.loaded"
    @click="openDialog"
  >
    <Icon name="sliders" />插件休眠{{ sharedHibernation.data ? " · " + (sharedHibernation.data.enabled ? "开" : "关") : sharedHibernation.loaded ? " · 待核实" : "" }}
  </Button>

  <Teleport to="body">
    <div v-if="open" id="plugin-hibernation-dialog" class="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-3" role="dialog" aria-modal="true" aria-label="插件休眠" @click.self="!saving && (open = false)">
      <div class="scroll-compact max-h-[90vh] w-[min(600px,96vw)] overflow-auto rounded-xl border border-border bg-card p-4 text-sm shadow-2xl [overflow-wrap:anywhere]">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="text-base font-semibold">插件休眠</h2>
          <Button variant="ghost" size="sm" :disabled="saving" @click="open = false">关闭</Button>
        </div>
        <p v-if="error" role="alert" class="mb-3 text-xs text-destructive">{{ error }}</p>
        <p v-if="loading" class="py-6 text-center text-xs text-muted-foreground">正在读取休眠设置…</p>
        <Button v-else-if="!base" variant="outline" size="sm" @click="loadForDialog">重新读取</Button>
        <div v-else class="flex flex-col gap-4">
          <label class="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
            <span>
              <span class="block font-medium">空闲时自动休眠</span>
              <span class="mt-1 block text-xs text-muted-foreground">仅释放支持休眠的插件进程。下次使用时自动唤醒，首次响应可能稍慢。已停用的插件不会被唤醒。</span>
            </span>
            <input id="hibernation-enabled" type="checkbox" role="switch" class="size-4 shrink-0 accent-primary" v-model="draft.enabled" :disabled="saving" />
          </label>
          <label class="flex items-center justify-between gap-3">
            <span>
              <span class="block font-medium">闲置时间（分钟）</span>
              <span class="mt-1 block text-xs text-muted-foreground">可填 1–1440 的整数，默认 5 分钟。</span>
            </span>
            <Input id="hibernation-idle-minutes" v-model="draft.idleMinutes" type="number" min="1" max="1440" step="1" class="w-28" :disabled="saving" />
          </label>
          <div>
            <h3 class="font-medium">可休眠的插件</h3>
            <p class="mt-1 text-xs text-muted-foreground">勾选保持常驻后，插件不会自动休眠。{{ base.idleMinutesByPlugin ? '出厂默认使用插件声明的分钟数，自定义可填 1–1440 的整数。' : '' }}</p>
            <Input
              v-if="idleRows.length" id="plugin-hibernation-search" v-model="search"
              class="mt-2" type="search" aria-label="搜索插件" placeholder="搜索插件名称或 ID" autocomplete="off"
            />
            <div class="mt-2 flex flex-col gap-2">
              <div v-for="row in visibleRows" :key="row.id" class="min-w-0 space-y-2 rounded-lg border border-border p-3 text-xs">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span class="font-medium">{{ names.get(row.id) || row.id }}</span>
                    <code v-if="names.get(row.id) && names.get(row.id) !== row.id" class="text-muted-foreground">{{ row.id }}</code>
                  </span>
                  <label class="flex shrink-0 items-center gap-2">
                    <input
                      type="checkbox" class="size-4 shrink-0 accent-primary" :checked="draft.alwaysOn.has(row.id)"
                      :aria-label="row.id + ' 保持常驻'" :disabled="saving" @change="toggleAlwaysOn(row.id, ($event.target as HTMLInputElement).checked)"
                    />
                    保持常驻
                  </label>
                </div>
                <div v-if="base.idleMinutesByPlugin" class="flex flex-wrap items-center gap-2">
                  <Select
                    :id="'hibernation-mode-' + row.id" :aria-label="row.id + ' 闲置时间模式'" class="min-w-0 flex-1 basis-32"
                    :model-value="row.mode" :options="idleOptions(row)" :disabled="saving"
                    @update:model-value="changeMode(row, $event)"
                  />
                  <label class="flex shrink-0 items-center gap-2">
                    <Input
                      :id="'hibernation-idle-' + row.id" :aria-label="row.id + ' 闲置分钟'" type="number"
                      class="w-24" min="1" max="1440" step="1" :disabled="saving || row.mode !== 'custom'"
                      :model-value="displayedIdleMinutes(row, draft.idleMinutes)" @update:model-value="row.custom = $event"
                    />
                    分钟
                  </label>
                </div>
              </div>
              <p v-if="!visibleRows.length" class="text-xs text-muted-foreground">{{ idleRows.length ? '没有匹配的插件。' : '当前没有可休眠的插件。' }}</p>
            </div>
          </div>
          <div v-if="unavailablePlugins.length">
            <Button variant="outline" size="sm" @click="showUnavailable = !showUnavailable">
              {{ showUnavailable ? '收起' : '展开' }}暂不参与休眠（{{ unavailablePlugins.length }}）
            </Button>
            <ul v-if="showUnavailable" class="mt-2 flex flex-col gap-1.5">
              <li v-for="p in unavailablePlugins" :key="p.id" class="rounded-lg border border-border px-3 py-2 text-xs">
                <span class="font-medium">{{ names.get(p.id) || p.id }}</span>
                <span class="ml-2 text-muted-foreground">{{ p.reason || "当前不支持休眠" }}</span>
              </li>
            </ul>
          </div>
          <p class="text-xs text-muted-foreground">内存为插件进程的常驻内存（RSS），不含外部程序。点击页面顶部刷新可更新读数。</p>
          <p v-if="validationError" role="alert" class="text-xs text-destructive">{{ validationError }}</p>
          <div class="flex justify-end gap-2">
            <Button variant="ghost" size="sm" :disabled="saving" @click="open = false">取消</Button>
            <Button size="sm" :disabled="saving" @click="save">{{ saving ? "保存中…" : "保存" }}</Button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
