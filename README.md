# MetaTrader Analyzer

[Open the app](https://wujiesixing.github.io/metatrader-analyzer/) · [简体中文](README_zh.md) · [User guide](docs/USER_GUIDE.md) · [Releases](https://github.com/wujiesixing/metatrader-analyzer/releases)

Review MT4 and MT5 trades and backtests in your browser. Compare performance by strategy or symbol, track drawdowns, and see which strategies tend to lose money at the same time.

## Get started

**Import a report.** Export an account statement or a backtest from MetaTrader, open the app and select **Import report**. Use HTML for MT4 and HTML or Excel for MT5. [Report formats and templates](docs/USER_GUIDE.md#import-a-report)

**Connect a running terminal.** Select **Connect MT4/MT5** and download MetaTrader Analyzer Bridge on the computer or Windows VPS running your terminals. Select the terminals, start the bridge and enter the pairing code in the app. The bridge is read-only.

- **MT5** — Enable **Python integration** under **Tools → Options → Community**.
- **MT4** — Attach the **MetaTraderAnalyzerReader** indicator to one chart and select **All History** in Account History. When upgrading to v2, update the bridge first, remove the old indicator and attach reader **2.00**.

[Bridge setup and troubleshooting](docs/USER_GUIDE.md#connect-mt4mt5) · [Terminal alerts](docs/USER_GUIDE.md#terminal-status-and-email-alerts)

## Work with your data

- Switch accounts and reports in **Analysis data**. By default, the app refreshes account data every minute and the current selection’s history every 10 minutes. Use **Refresh trade history** for an immediate full check.
- [Execution quality](docs/USER_GUIDE.md#pending-prices-and-slippage) shows entry and exit slippage from the current trade history. Results update whenever that history changes.
- Selected terminals follow account switches. Account refresh updates automatic groups and leaves manual groups unchanged. Each account counts once, even across multiple terminals.
- Trade data is processed and stored in your browser. [Export a backup](docs/USER_GUIDE.md#back-up-and-restore-data) before clearing site data or switching browsers.

[Statistics](docs/USER_GUIDE.md#how-statistics-are-calculated) · [Developer guide](docs/DEVELOPMENT.md) · [Report an issue](https://github.com/wujiesixing/metatrader-analyzer/issues) · [MIT license](LICENSE)
