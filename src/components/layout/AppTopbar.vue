<script setup lang="ts">
import { Github, Languages, Menu, MonitorDown, Printer, Share, PlusSquare, X } from 'lucide-vue-next'
import { useTradeWorkspace } from '../../composables/useTradeWorkspace.ts'
import { usePwaInstall } from '../../composables/usePwaInstall.ts'
import { titles } from '../../config/navigation.ts'
import { language, setLanguage, translate } from '../../i18n.ts'
import AppSelect from '../AppSelect.vue'

const { page, mobile, printReport } = useTradeWorkspace()
const { canInstall, prompting, iosGuideOpen, triggerInstall, closeIosGuide } = usePwaInstall()
const mark = import.meta.env.BASE_URL + 'brand/web-mark.png'
const languages = [{ value: 'en', label: 'English' }, { value: 'zh', label: '简体中文' }]
function chooseLanguage(value: unknown) {
  if (value === 'en' || value === 'zh') setLanguage(value)
}
</script>

<template>
  <header class="topbar">
    <div class="topbar-context">
      <button
        class="mobile-menu icon-button"
        :aria-label="translate('打开导航')"
        aria-controls="site-navigation"
        :aria-expanded="mobile"
        @click="mobile = true"
      >
        <Menu :size="20" />
      </button>
      <img class="mobile-brand-mark" :src="mark" alt="" width="22" height="22" />
      <span>{{ translate(titles[page][0]) }}</span>
    </div>
    <div class="header-actions">
      <button
        v-if="canInstall"
        type="button"
        class="icon-button pwa-install-btn"
        :disabled="prompting"
        :title="translate('安装应用')"
        :aria-label="translate('安装应用')"
        @click="triggerInstall"
      >
        <MonitorDown :size="18" aria-hidden="true" />
      </button>
      <button
        class="icon-button"
        :title="translate('打印 / 保存 PDF')"
        :aria-label="translate('打印 / 保存 PDF')"
        @click="printReport"
      >
        <Printer :size="18" aria-hidden="true" />
      </button>
      <AppSelect
        class="language-picker"
        :aria-label="translate('语言')"
        :model-value="language"
        :options="languages"
        :panel-min-width="138"
        @update:model-value="chooseLanguage"
      >
        <template #trigger><Languages :size="18" aria-hidden="true" /></template>
      </AppSelect>
      <a
        class="icon-button"
        href="https://github.com/wujiesixing/metatrader-analyzer"
        target="_blank"
        rel="noopener noreferrer"
        :aria-label="translate('GitHub 仓库')"
        :title="translate('GitHub 仓库')"
      >
        <Github :size="18" aria-hidden="true" />
      </a>
    </div>
  </header>

  <Teleport to="body">
    <div v-if="iosGuideOpen" class="modal-overlay" @click.self="closeIosGuide">
      <section class="modal pwa-ios-dialog" role="dialog" aria-modal="true" aria-labelledby="pwa-ios-title">
        <button
          type="button"
          class="modal-close icon-button"
          :aria-label="translate('关闭提示')"
          @click="closeIosGuide"
        >
          <X :size="20" />
        </button>
        <h2 id="pwa-ios-title">{{ translate('安装应用到主屏幕') }}</h2>
        <p>{{ translate('当前浏览器为 Safari，可按以下步骤将 MetaTrader Analyzer 安装为桌面应用：') }}</p>
        <ol class="pwa-ios-steps">
          <li>
            <Share :size="15" aria-hidden="true" />
            <span>{{ translate('点击浏览器工具栏中的「分享」按钮') }}</span>
          </li>
          <li>
            <PlusSquare :size="15" aria-hidden="true" />
            <span>{{ translate('在菜单中选择「添加到主屏幕」并确认') }}</span>
          </li>
        </ol>
      </section>
    </div>
  </Teleport>
</template>
