# MetaTrader Analyzer

[打开网站](https://wujiesixing.github.io/metatrader-analyzer/) · [English](README.md) · [使用指南](docs/USER_GUIDE_zh.md) · [下载与版本](https://github.com/wujiesixing/metatrader-analyzer/releases)

在浏览器中复盘 MT4 / MT5 交易和回测。按策略或品种比较盈亏，查看收益曲线和最大回撤，找出容易同时亏损的策略。

## 快速开始

**导入报告**　从终端导出账户历史或回测报告，在网页点击「导入报告」。MT4 支持 HTML，MT5 支持 HTML 和 Excel。[报告格式与模板](docs/USER_GUIDE_zh.md#导入报告)

**连接终端**　在网页点击「连接 MT4/MT5」，把 MetaTrader Analyzer Bridge 下载到运行终端的电脑或 Windows VPS。勾选终端、启动桥接，再回到网页输入配对码。桥接只读，不执行交易。

- **MT5**　在「工具 → 选项 → 社区」开启「与 Python 集成」。
- **MT4**　把只读指标 **MetaTraderAnalyzerReader** 手动挂到一张图表，在「账户历史」选择「全部历史」。

[桥接配置与排错](docs/USER_GUIDE_zh.md#连接-mt4mt5) · [终端异常与邮件提醒](docs/USER_GUIDE_zh.md#终端状态与邮件提醒)

## 使用数据

- 在「分析数据」中切换账户或报告。需要立即读取历史时，点「更新交易历史数据」。
- 在「设置 → 数据与分组」创建手动组，自由组合账户和报告。自动组仅在点击「获取终端账户」或「更新成员」时同步成员。
- 交易数据在浏览器中处理和保存。清理网站数据或更换浏览器前，请先[导出备份](docs/USER_GUIDE_zh.md#备份与恢复数据)。

[统计口径](docs/USER_GUIDE_zh.md#统计口径) · [开发手册](docs/DEVELOPMENT_zh.md) · [问题反馈](https://github.com/wujiesixing/metatrader-analyzer/issues) · [MIT 许可证](LICENSE)
