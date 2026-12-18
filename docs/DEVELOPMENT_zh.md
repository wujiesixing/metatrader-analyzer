# MetaTrader Analyzer 开发手册

[English](DEVELOPMENT.md) · [使用指南](USER_GUIDE_zh.md)

## 目录

- [版本兼容策略](#版本兼容策略)
- [开发网站](#开发网站)
- [构建 MetaTrader Analyzer Bridge](#构建-metatrader-analyzer-bridge)
- [验收 MT4 读取器](#验收-mt4-读取器)
- [发布到 GitHub Pages](#发布到-github-pages)
- [发布 MetaTrader Analyzer Bridge Release](#发布-metatrader-analyzer-bridge-release)
- [项目目录](#项目目录)

## 版本兼容策略

开发、测试和发布时，默认网站、MetaTrader Analyzer Bridge 和 MT4 读取器都使用各自的最新版本。仅支持这一组合，无需兼容旧版代码或程序。

修改接口或数据格式时，同步更新相关组件、测试和文档。移除已废弃的实现，不为旧版本保留兼容分支或回退逻辑。

### 桥接账户与刷新

网站与桥接程序 2.0.0 使用只读协议 `protocol: 2`，MT4 读取器版本为 `2.00`。两个接口都校验网页来源、配对码及终端勾选范围。响应禁止 HTTP 缓存。网站保留用户已有数据，不复用旧协议的同步凭据。

- 账户由平台、去除首尾空格并转小写的券商服务器名、账号字符串唯一确定。桥接处理勾选、换号和同账户终端间的重试。网页按地址和 `bridgeId` 确认连接，不保存终端目录或终端与账号的映射。
- `GET /v2/sources` 同时返回有序账户列表、逐终端健康状态和实时摘要。每个账户一行，首次无法确认身份的终端进入 `pending`，无实时数据时 `live` 为 `null`。只用完整名册替换该连接的成员和顺序。名册不完整时接纳已确认新增，仅在 `baseRosterRevision` 匹配请求的 `X-Roster-Revision` 时应用明确的 `removedAccountIds`。请求失败不改成员。
- `GET /v2/accounts/{accountId}/sync` 按账户核验历史、持仓及品种参数，不调整组成员。可发送 `X-Sync-Mode`（`auto` 或 `full`）和上次成功提交的 `X-Sync-Cursor`。切换实际读取终端、桥接重启、游标不可用或距上次全量核验满 24 小时时重新核验全量。手动更新交易历史也要求全量核验。
- 自动组及组内单项只读该连接。单账户和手动组按保存顺序重试。连接故障降低整条连接的优先级，账户故障只影响该账户的相应来源。桥接忙时稍后重试，不当作终端离线。切换来源时，不能把原来源的余额或游标当作新来源的数据。

- 如果已开始的流明确返回 `retryFull: true`，先废弃整批，再用 `X-Sync-Retry: 1`、`X-Sync-Mode: full` 且不带游标重读一次。网页增量对账失败也使用这一次重试额度。重试失败保留原数据。

### 历史核验和保存

- 按终端时间传输毫秒时间戳，票号用字符串。增量核验从最近一条历史记录所在秒往前回看 24 小时。MT5 验明前段未变才可缩小替换区间，最后一秒整体保留。MT4 窗口有变化时发送整个窗口。历史模式为 `replaceAll`、`replaceWindow`（左闭右开）或 `unchanged`，持仓独立为 `replace` 或 `unchanged`。核验范围以 `verifiedScope` 为准。
- 小批次返回 JSON。大批次使用 NDJSON 的 `begin`、`part`、`end` 记录，每个数据片最多 2,000 行、1 MiB，每批最多 4,096 条记录、解压后 256 MiB。网络块可以跨行或包含多行。检查批次、片序、表结构、摘要和行数，缺失结束记录时整批丢弃。即使 HTTP 已返回 200，也必须等完整核验通过才提交。禁止拼接不同批次或终端的半批结果。
- MT5 按时间段读取订单和成交，分开核验。零总数与非空明细冲突时，按独立区间复读并逐票比较内容。非零计数不符、缺失、重复或内容不同均不能提交。品种参数按原始品种引用。MT4 分开统计历史池总数和已平仓、资金及信用记录数，不计入已取消的挂单。
- 桥接只保留有界的内存核验信息，不建永久历史库。浏览器按需加载本地历史，校验身份、时间范围、票号、数量及余额后，连同对应游标保存。备份时读取所选范围全部条目，即使本次会话未打开。备份排除配对码、游标、绑定版本和原始同步缓存。
- 「滑点」（`/slippage`）与「交易记录」共用交易历史，筛选条件相互独立。历史变化时重新计算滑点统计。打开页面不额外请求桥接，也不单独保存交易副本或分析结果。导入、同步和 JSON 备份保留滑点计算所需的成交明细。「交易记录」表格及其 Excel 导出不展示这些附加字段。
- 项目锁定的 MetaTrader5 Python SDK 5.0.6231 的 [TradeDeal](https://www.mql5.com/zh/docs/python_metatrader5/mt5historydealsget_py) 只有成交原因，没有 MQL5 的 [`DEAL_SL` 和 `DEAL_TP`](https://www.mql5.com/zh/docs/constants/tradingconstants/dealproperties)。止损、止盈以直接平仓订单的原因和指定价为依据。不要用开仓订单附带的止损止盈、备注或实际成交价补缺。升级 SDK 时可离线检查 `MetaTrader5.TradeDeal.__match_args__`。

## 开发网站

网站采用 Vue、TypeScript、Vite、ECharts 和 SheetJS。使用与 GitHub Actions 相同的 Node.js 22 系列（22.12 或更新版本），以及 `package.json` 中指定版本的 pnpm。

```sh
pnpm install --frozen-lockfile
pnpm run dev
pnpm run typecheck
pnpm test
```

默认开发地址为 [http://127.0.0.1:5173/](http://127.0.0.1:5173/)。源码目录尚未打包时，开发服务器可以提供内置 MT4 读取器的 Python 脚本。生成静态网站前先构建四个正式下载包。`pnpm run build` 默认使用 `/metatrader-analyzer/`，核对桥接发布清单后写入 `dist/`。SheetJS 在安装依赖时下载，并随网站打包。

## 构建 MetaTrader Analyzer Bridge

使用 Windows x64 的 Python 3.13 环境构建 MetaTrader Analyzer Bridge。每次打包将 Windows 程序、macOS 和 Linux Wine 包、Python 脚本及发布清单一并写入 `public/bridge-downloads/`。发布清单包含 Windows 程序的 SHA-256，网站构建和 Release 工作流会与打包文件核对。打包脚本默认使用正式配置，Pages 和 Release 工作流也使用这一配置。

```powershell
python -m pip install --only-binary=:all: -r bridge/requirements-build.txt
python -m unittest discover -s tests/python -p "test_*.py"
python scripts/package_bridge.py
pnpm run build
```

正式包在「允许连接的网页地址」中预填项目网站。要测试正式包连接本地 Vite，在桥接的允许地址列表加入 `http://127.0.0.1:5173/`，或在运行 Python 脚本时传入 `--origin http://127.0.0.1:5173/`。

## 验收 MT4 读取器

桌面桥接包、Python 脚本和网页使用仓库内的 `bridge/mt4/MetaTraderAnalyzerReader.ex4`。修改源码后，用 MT4 安装目录的 `metaeditor.exe` 执行 `/compile:"<MetaTraderAnalyzerReader.mq4 的干净副本的绝对路径>" /log`。检查编译日志中的错误和警告，再替换仓库的 `.ex4` 并打包。CI 打包已编译的读取器。正式版由用户首次手动挂载。 [MetaEditor 命令行编译](https://www.metatrader5.com/en/metaeditor/help/beginning/integration_ide)

读取器默认每 4 秒发送一次心跳，身份、连接或笔数变化时立即发送。桥接拒绝超过 12 秒或早于终端启动时间的心跳。每轮请求带随机编号、起始秒和片序。桥接消费完一片后才请求下一片，读取器等待确认期间继续发送心跳。单片上限为 2,000 行、1 MiB。无进度超过 30 秒、整轮超过 5 分钟、换号或校验失败时中止并清理交换文件。

在 Windows 上发布前，使用本机的 MT4 安装路径运行启动验收。

```powershell
python tests/integration/mt4_startup_smoke.py --terminal "C:\Program Files (x86)\MetaTrader 4-2\terminal.exe"
```

重复传入 `--terminal` 可逐一验证多套 MT4。替换正式版读取器前，也可用 `--reader` 指定刚编译的 `.ex4`。测试通过专用图表模板启动干净的便携副本，核对读取器能否加载和初始化。测试只使用标准样本数据，无需登录。GitHub 托管运行器没有预装 MT4，这项验收在本地运行。 [MT4 启动配置](https://www.metatrader4.com/en/trading-platform/help/service/start_conf_file)

## 发布到 GitHub Pages

在仓库打开 **Settings → Pages**，将 **Build and deployment → Source** 设为 **GitHub Actions**。推送到 `main` 会触发 **Build and release MetaTrader Analyzer Bridge**，打包完成后调用独立的 **Deploy to GitHub Pages** 工作流。手动部署时，在 **Actions → Build and release MetaTrader Analyzer Bridge → Run workflow** 选 `main`。`deploy` 成功后，在 **Settings → Pages** 查看网站地址。 [GitHub Pages 发布源设置](https://docs.github.com/zh/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

如果 `build-site` 成功、只有 `deploy` 失败，可以在 `github-pages` 产物有效期间选 **Re-run jobs → Re-run failed jobs**。产物过期后，用 **Run workflow** 重新构建和发布。

## 发布 MetaTrader Analyzer Bridge Release

只改网站时推送到 `main` 即可部署 Pages。发布新的桥接桌面程序或独立脚本版本时，再创建版本标签。

正式发布采用 `A.B.C` 版本号。底层架构、兼容性等重大变更递增 `A`，功能迭代递增 `B`，Bug 修复递增 `C`。所递增位右边的各位归零。

发布前同步更新 `package.json` 和 `bridge/branding.py` 中的版本。将发布提交推送到 `main` 后，为该提交打上对应的 `vA.B.C` 标签。在 PowerShell 里从 `package.json` 读取当前版本。

```powershell
$releaseVersion = node -p "require('./package.json').version"
git tag "v$releaseVersion"
git push origin "v$releaseVersion"
```

**Build and release MetaTrader Analyzer Bridge** 会测试并构建桥接程序，先将四个下载文件上传到草稿，再发布到 **Releases**。上传中断时，重跑可继续完成草稿。正式发布后，重跑会检查下载文件是否齐全。发布更新后的程序时，请使用新的版本号和标签。 [GitHub CLI 发布文档](https://cli.github.com/manual/gh_release_create)

| 平台 | 发布文件 |
| --- | --- |
| Windows x64 | `MetaTraderAnalyzerBridge.exe` |
| macOS（Wine） | `MetaTraderAnalyzerBridge-macOS-Wine.zip` |
| Linux（Wine） | `MetaTraderAnalyzerBridge-Linux-Wine.tar.gz` |
| Windows x64（Python） | `MetaTraderAnalyzerBridge.py` |

## 项目目录

| 目录 | 内容 |
| --- | --- |
| `src/` | 网页源码。导入与连接弹窗位于 `components/import/`，`lib/` 下按统计分析、报表解析和 MT4/MT5 连接分组。 |
| `bridge/local/` | MetaTrader Analyzer Bridge 桌面程序、命令行脚本和 Wine 启动器。 |
| `bridge/remote/` | 带鉴权的只读连接协议、终端读取逻辑和 HTTPS 证书管理。 |
| `bridge/mt4/` | MT4 只读指标源码、编译产物和安装逻辑。 |
| `public/` | 网站使用的品牌素材和生成的桥接下载包。 |
| `scripts/` | MetaTrader Analyzer Bridge 打包和 Release 发布。 |
| `tests/web/`、`tests/python/` | 网页和 Python 桥接测试。 |
| `tests/integration/` | 正式 MT4 读取器的隔离启动验收脚本。 |
