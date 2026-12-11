<script setup lang="ts">
import { computed } from 'vue'
import { ShieldCheck, X } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { nav } from '../../config/navigation.ts'
import { pageToPath } from '../../lib/router.ts'
import AppSelect from '../AppSelect.vue'

const {
  page,
  mobile,
  navigateTo,
  accountOptions,
  activeAccountId,
  switchAccount,
  busy,
  accountsReady,
} = useTradeWorkspace()

const sectionLabels = {
  groups: '账户组',
  accounts: '连接账户',
  reports: '导入的报告',
} as const
const mark = import.meta.env.BASE_URL + 'brand/web-mark.png'
const homePath = pageToPath('dashboard', import.meta.env.BASE_URL)
const accounts = computed(() => {
  const showSections = new Set(accountOptions.value.map((item) => item.section)).size > 1 ||
    accountOptions.value.some((item) => item.isGroup)
  return accountOptions.value.map(({ id, name, detail, section, statusTone }) => ({
    value: id,
    label: name,
    detail,
    ...(showSections ? { section: translate(sectionLabels[section]) } : {}),
    statusTone,
  }))
})
</script>

<template>
  <aside id="site-navigation" :class="['sidebar', { open: mobile }]" @keydown.esc="mobile = false">
    <div class="sidebar-brand-row">
      <a class="brand" :href="homePath" @click.prevent="navigateTo('dashboard')">
        <img :src="mark" class="brand-mark" alt="" width="37" height="37" />
        <span>MetaTrader Analyzer</span>
      </a>
      <button class="icon-button mobile-menu" :aria-label="translate('关闭导航')" @click="mobile = false">
        <X :size="19" />
      </button>
    </div>
    <AppSelect
      class="account-picker"
      :class="{ 'account-picker-empty': !accounts.length }"
      :label="translate('分析数据')"
      :aria-label="translate('切换分析数据')"
      :model-value="activeAccountId"
      :options="accounts"
      :placeholder="accountsReady ? '暂无账户或报告' : '正在加载本地数据…'"
      :searchable="accounts.length > 4"
      :search-placeholder="translate('搜索账户或服务器')"
      :disabled="busy || !accountsReady || !accounts.length"
      @update:model-value="switchAccount(String($event))"
    />
    <nav :aria-label="translate('主导航')" class="nav-groups">
      <div v-for="section in nav" :key="section.label" class="nav-group">
        <p class="nav-label">{{ translate(section.label) }}</p>
        <button
          v-for="item in section.items"
          :key="item.id"
          :class="['nav-item', { active: page === item.id }]"
          :aria-current="page === item.id ? 'page' : undefined"
          @click="navigateTo(item.id)"
        >
          <component :is="item.icon" :size="17" /><span>{{ translate(item.name) }}</span>
        </button>
      </div>
    </nav>
    <div class="sidebar-bottom">
      <div class="privacy">
        <ShieldCheck :size="18" />
        <span>{{ translate('交易分析在本机完成') }}</span>
      </div>
    </div>
  </aside>
</template>
