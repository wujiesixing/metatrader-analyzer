# MetaTrader Analyzer

[打开网站](https://wujiesixing.github.io/metatrader-analyzer/) · [English](README.md) · [使用指南](docs/USER_GUIDE_zh.md) · [下载与版本](https://github.com/wujiesixing/metatrader-analyzer/releases)

在浏览器中复盘 MT4 / MT5 交易和回测。按策略或品种比较盈亏，查看收益曲线和最大回撤，找出容易同时亏损的策略。

## 快速开始

**导入报告**　从终端导出账户历史或回测报告，在网页点击「导入报告」。MT4 支持 HTML，MT5 支持 HTML 和 Excel。[报告格式与模板](docs/USER_GUIDE_zh.md#导入报告)

**连接终端**　在网页点击「连接 MT4/MT5」，把 MetaTrader Analyzer Bridge 下载到运行终端的电脑或 Windows VPS。勾选终端、启动桥接，再回到网页输入配对码。桥接只读，不执行交易。

- **MT5**　在「工具 → 选项 → 社区」开启「与 Python 集成」。
- **MT4**　将只读指标 **MetaTraderAnalyzerReader** 手动挂到一张图表，在「账户历史」选择「全部历史」。升级到 v2 时，先更新桥接程序，再移除旧指标，挂载 **2.00** 版读取器。

[桥接配置与排错](docs/USER_GUIDE_zh.md#连接-mt4mt5) · [终端异常与邮件提醒](docs/USER_GUIDE_zh.md#终端状态与邮件提醒)

## 使用数据

- 在「分析数据」中切换账户或报告。默认每分钟刷新账户数据，每 10 分钟刷新当前选择的交易历史。点「更新交易历史数据」可立即完整核验。
- 在[滑点](docs/USER_GUIDE_zh.md#滑点)页查看开仓、平仓的成交价与参考价之间的偏差。统计结果随交易历史更新。
- 已勾选的终端切换账号后会自动共享新账号。网页刷新账户时同步自动组成员，手动组保持不变。同一账户在多个终端登录只计一次。
- 交易数据在浏览器中处理和保存。清理网站数据或更换浏览器前，请先[导出备份](docs/USER_GUIDE_zh.md#备份与恢复数据)。

[统计口径](docs/USER_GUIDE_zh.md#统计口径) · [开发手册](docs/DEVELOPMENT_zh.md) · [问题反馈](https://github.com/wujiesixing/metatrader-analyzer/issues) · [MIT 许可证](LICENSE)
