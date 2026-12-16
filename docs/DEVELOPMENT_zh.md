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

- 账户按平台、去除首尾空格并转小写的券商服务器名、账号唯一确定。实时数据和历史跟随该标识。终端勾选、换号、同账号终端之间的重试由桥接处理。
- 每次成功读取 `GET /v1/sources` 后，网页只更新该连接的账户集合和自动组。每个账户一行，网页沿用桥接返回的顺序，以平台、账号和服务器展示账户，并按单终端状态预警。未确认身份的终端放入 `pending`，不阻塞其他终端更新。请求失败保留原集合。
- 自动组及组内单项读取限定到组的连接。单账户和手动组按保存顺序重试。连接失败时降低该连接的优先级，历史读取失败只降低该账户在该连接上的读取优先级。换连接后重新校验全量历史，不沿用其他连接的增量游标或 ETag。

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
