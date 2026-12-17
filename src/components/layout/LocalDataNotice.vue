<script setup lang="ts">
import { ChevronDown, ShieldCheck } from 'lucide-vue-next'
import { translate } from '../../i18n.ts'
</script>

<template>
  <details class="local-data-notice">
    <summary>
      <ShieldCheck class="local-data-icon" :size="23" aria-hidden="true" />
      <span class="local-data-summary">
        <strong>{{ translate('交易分析在本机完成') }}</strong>
        <span>{{ translate('报表和 MT4/MT5 交易历史在浏览器内处理，网站不会上传这些数据。') }}</span>
      </span>
      <span class="local-data-toggle">
        <span>{{ translate('数据处理方式') }}</span>
        <ChevronDown :size="16" aria-hidden="true" />
      </span>
    </summary>
    <dl>
      <div>
        <dt>{{ translate('浏览器存储') }}</dt>
        <dd>{{ translate('Excel 和 HTML 报表在本机解析。交易历史、策略规则和品种规则保存在当前浏览器的站点数据中。') }}</dd>
      </div>
      <div>
        <dt>MetaTrader Analyzer Bridge</dt>
        <dd>{{ translate('浏览器使用配对码只读获取交易。本机地址直接连接，通过其他设备访问时使用 HTTPS。账户登录与切换在交易终端中完成。') }}</dd>
      </div>
      <div>
        <dt>{{ translate('备份与删除') }}</dt>
        <dd>{{ translate('在「设置与备份」中可导出本地备份，或清除已保存的交易历史。') }}</dd>
      </div>
    </dl>
  </details>
</template>

<style scoped>
.local-data-notice {
  margin-bottom: 20px;
  border: 1px solid #365c50;
  border-radius: 12px;
  background: #172b2a;
}
.local-data-notice summary {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
  list-style: none;
  border-radius: 11px;
  padding: 14px 16px;
  cursor: pointer;
}
.local-data-notice summary::-webkit-details-marker {
  display: none;
}
.local-data-notice summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.local-data-icon {
  color: var(--accent);
}
.local-data-summary {
  display: grid;
  gap: 4px;
  line-height: 1.55;
}
.local-data-summary strong {
  color: #beefdf;
  font-size: 15px;
}
.local-data-summary > span,
.local-data-notice dd {
  color: var(--muted);
}
.local-data-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--accent);
  font-size: 12px;
}
.local-data-notice[open] .local-data-toggle svg {
  transform: rotate(180deg);
}
.local-data-notice dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 14px 24px;
  margin: 0 16px;
  border-top: 1px solid #365c50;
  padding: 14px 0 16px;
}
.local-data-notice dt {
  margin-bottom: 4px;
  color: #e5eef4;
  font-weight: 600;
}
.local-data-notice dd {
  margin: 0;
  line-height: 1.65;
}
@media (max-width: 600px) {
  .local-data-toggle > span {
    display: none;
  }
}
@media print {
  .local-data-notice {
    display: none;
  }
}
</style>
