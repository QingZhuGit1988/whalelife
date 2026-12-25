<!--
  Copyright (c) 2026 iinukami and contributors.
  SPDX-License-Identifier: AGPL-3.0-only
  Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
-->
<script setup lang="ts">
import { computed } from 'vue'
import {
  SelectContent, SelectItem, SelectItemIndicator, SelectItemText, SelectPortal,
  SelectRoot, SelectTrigger, SelectValue, SelectViewport,
} from 'reka-ui'
import Icon from '@/components/ui/Icon.vue'

// 使用配置页的专用下拉框。reka-ui 的原语和插槽使用标准 VDOM。
const props = defineProps<{
  id: string
  disabled?: boolean
  options: { value: string; label: string; detail?: string }[]
}>()
const model = defineModel<string>({ default: '' })
const selected = computed(() => props.options.find((item) => item.value === model.value))
const title = computed(() => [selected.value?.label, selected.value?.detail].filter(Boolean).join(' · '))

// SelectItem 保留空串给占位状态。统一加前缀使「未绑定」也能选中，外部始终保留原 ID。
const key = computed({
  get: () => ':' + model.value,
  set: (value: string) => { model.value = value.slice(1) },
})
</script>

<template>
  <SelectRoot v-model="key" :disabled="disabled">
    <SelectTrigger
      :id="id"
      :title="title"
      class="group flex h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-card px-3 text-left text-[13px] text-foreground transition-colors hover:border-primary/50 focus-visible:border-primary disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:border-primary data-[state=open]:ring-2 data-[state=open]:ring-ring/20"
    >
      <SelectValue class="flex min-w-0 flex-1 items-center gap-2">
        <span class="min-w-0 truncate" :class="{ 'max-w-2/3 shrink-0': selected?.detail }">
          {{ selected?.label || model || '暂无选项' }}
        </span>
        <span v-if="selected?.detail" class="min-w-0 truncate text-xs text-muted-foreground">{{ selected.detail }}</span>
      </SelectValue>
      <Icon name="chevron-down" class="text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
    </SelectTrigger>

    <SelectPortal>
      <SelectContent
        position="popper"
        :side-offset="5"
        :collision-padding="8"
        class="z-50 max-h-[min(20rem,var(--reka-select-content-available-height))] w-[var(--reka-select-trigger-width)] max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
      >
        <SelectViewport class="min-h-0 p-1">
          <SelectItem
            v-for="item in options"
            :key="item.value"
            :value="':' + item.value"
            :text-value="item.label"
            class="relative flex min-h-9 cursor-pointer items-center rounded-md py-2 pr-9 pl-2.5 text-[13px] leading-snug outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=checked]:font-medium [@media(pointer:coarse)]:min-h-11"
          >
            <SelectItemText class="min-w-0 [overflow-wrap:anywhere]">
              {{ item.label }}
              <span v-if="item.detail" class="mt-0.5 block text-xs text-muted-foreground">{{ item.detail }}</span>
            </SelectItemText>
            <SelectItemIndicator class="absolute right-2.5 text-primary"><Icon name="check" /></SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
