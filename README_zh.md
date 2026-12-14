# MetaTrader Analyzer

[English](README.md)

在浏览器分析 MetaTrader 4 和 MetaTrader 5 的交易历史。交易历史、账户设置和策略规则都保存在当前浏览器。

## 目录

- [快速开始](#快速开始)
- [导入报告](#导入报告)
- [连接 MT4/MT5](#连接-mt4mt5)
  - [设置 MetaTrader Analyzer Bridge](#设置-metatrader-analyzer-bridge)
  - [设置 MT4 读取器](#设置-mt4-读取器)
  - [设置 MT5 连接](#设置-mt5-连接)
  - [登录系统后自动启动终端](#登录系统后自动启动终端)
  - [在浏览器中读取账户](#在浏览器中读取账户)
  - [自动 HTTPS 证书原理](#自动-https-证书原理)
  - [运行命令行脚本](#运行命令行脚本)
- [刷新已连接的账户](#刷新已连接的账户)
- [终端状态与邮件提醒](#终端状态与邮件提醒)
- [备份与恢复数据](#备份与恢复数据)
- [分析交易](#分析交易)
  - [策略归类与相关性](#策略归类与相关性)
  - [统计口径](#统计口径)
- [开源许可](#开源许可)

## 快速开始

打开网站，按交易数据的来源选择一种方式。 [MetaTrader Analyzer](https://wujiesixing.github.io/metatrader-analyzer/)

- **已有报告，或准备从终端导出。** 按[导入报告](#导入报告)的步骤操作。
- **MT4 或 MT5 运行在当前电脑或 Windows VPS。** 打开「连接 MT4/MT5」，按 [MetaTrader Analyzer Bridge 连接步骤](#连接-mt4mt5)操作。

导入或读取成功后，网页会选中刚保存的数据。在侧栏点「账户总览」看汇总，或点「交易记录」核对每笔记录。用「分析数据」切换已保存的报告和终端账户。

## 导入报告

1. 从桌面终端导出要分析的账户历史或策略测试报告。
   - **MT4**。打开「查看 → 终端 → 账户历史」，右键选择「全部历史」或自定义时间范围，再选「保存为报告」或「保存为详细报告」，导出 HTML。 [MT4 账户历史报告](https://www.metatrader4.com/en/trading-platform/help/overview/terminal/terminal_account_history)
   - **MT5**。打开「查看 → 工具箱 → 历史」，右键选择时间范围，再从「报告」菜单导出 HTML 或 Excel。 [MT5 历史报告说明](https://www.metatrader5.com/zh/terminal/help/trading_advanced/history_report)
   - **策略测试器**。单次回测完成后，MT4 在「结果」或「报告」中保存 HTML。MT5 从回测结果导出 HTML 或 Excel 格式的 `ReportTester` 文件。 [MT4 测试结果](https://www.metatrader4.com/en/trading-platform/help/autotrading/tester/tester_results) · [MT5 策略测试](https://www.metatrader5.com/zh/terminal/help/algotrading/testing)
2. 在网页点「导入报告」，选择文件或把报告拖入上传区域。支持 `.xlsx`、`.xls`、`.csv`、`.html` 和 `.htm`。
3. 弹窗关闭后，打开「交易记录」核对数据。「分析数据」列表会显示「导入的报告」标记。再次导入同一平台、券商服务器和账号的历史报告，会更新已导入的条目并保留策略规则。同一账号的桥接数据单独保存。缺少服务器或账号的报告也会单独保存。

策略测试报告会在「分析数据」列表中单独保存，并标记为「MT4 回测」或「MT5 回测」。重新导入导出的 Excel 或恢复 JSON 备份时，也会保留回测标记。

自行整理表格时，先在导入窗口点「下载示例模板」并保留表头。至少要有「时间」或开平仓时间、「品种」、「类型」（如「买入」或「卖出」）和「利润」。订单、手数、费用、Magic、备注和价格可选。网页读取第一个能识别的工作表。

## 连接 MT4/MT5

### 设置 MetaTrader Analyzer Bridge

1. 在网页点「连接 MT4/MT5」，下载适用于运行终端的电脑的 MetaTrader Analyzer Bridge。Windows x64 用户在终端所在的 Windows 会话中打开下载的 EXE。
2. 在「MT4/MT5 终端」中勾选要共享的终端。点第一列表头的复选框可以全选或取消全选。未运行的终端可以先勾选。远程模式下，终端启动且桥接验证已登录的账户后，该账户才会出现在网页账户列表中。找不到安装时，点「添加终端」，MT4 选 `terminal.exe`，MT5 选 `terminal64.exe`。同时运行多个终端时，每个终端使用独立的安装目录。
3. 填写「桥接地址（域名 / IP）」和「端口」。桥接地址指运行 MetaTrader Analyzer Bridge 的电脑，必须能从查看数据的浏览器访问。填写远程地址后会显示「HTTPS 证书」。

   | 浏览器所在位置 | 桥接地址 | 端口 | HTTPS 证书 |
   | --- | --- | --- | --- |
   | 和终端在同一台电脑 | `localhost`、`127.0.0.1` 或留空 | `8765` 或留空 | 无需设置 |
   | 另一台电脑，例如 Windows VPS | 运行 MetaTrader Analyzer Bridge 的电脑可被访问的域名或 IP | 空闲端口，例如 `8443` | **自动签发（Let's Encrypt）**或**使用已有 PEM 文件** |

4. 在「允许连接的网页地址」中填写浏览器打开的 MetaTrader Analyzer 地址。多个地址用逗号分隔。单独填写 `*` 可允许任意网页凭有效配对码连接。只列出平时使用的网址，可以把连接范围限制到这些网站。
5. 点「连接设置」右上角、标题旁的「启动桥接」，按 Windows 提示授权。使用自动签发时，接受 Let's Encrypt 订阅者协议。「端口」下方提示需要放行的桥接端口，跨设备连接时也要在 VPS 云防火墙或路由器放行。自动签发所需的公网 TCP `80` 显示在证书选项下方。

桥接按网站的协议、域名或 IP 及端口匹配网页来源。同一来源下的多个页面共用一条配置。正式版预填项目网站地址。

MetaTrader Analyzer Bridge 首次使用时自动生成配对码，通过当前 Windows 用户保护后保存，重启会沿用。要更换配对码，先停止桥接，再点「配对码」旁的「重置」。 [Windows 数据保护 API](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)

| 平台 | 启动 MetaTrader Analyzer Bridge |
| --- | --- |
| Windows x64 | 双击下载的 `.exe`，程序已包含 Python 和桥接依赖。 |
| macOS（Wine 试用） | 解压下载的 ZIP 并打开 `MetaTraderAnalyzerBridge.command`，使用终端所在的 64 位 Wine 环境。 |
| Linux（Wine 试用） | 解压下载的 `.tar.gz`，运行 `MetaTraderAnalyzerBridge.desktop`，或将 `MetaTraderAnalyzerBridge.sh` 作为程序运行。使用终端所在的 64 位 Wine 前缀。 |

同时存在 MT4 和 MT5 的默认前缀时，启动器优先选 MT5。要连接单独前缀中的 MT4，或使用自定义 Wine 安装，可通过 `WINEPREFIX` 和 `METATRADER_ANALYZER_BRIDGE_WINE` 指定。 [MT4 macOS 安装说明](https://www.metatrader4.com/en/trading-platform/help/userguide/install_mac) · [MT4 Linux 安装说明](https://www.metatrader4.com/en/trading-platform/help/userguide/install_linux) · [MT5 macOS 安装说明](https://www.metatrader5.com/en/terminal/help/start_advanced/install_mac) · [MT5 Linux 安装说明](https://www.metatrader5.com/en/terminal/help/start_advanced/install_linux)

Windows 程序的下载记录较少时，Edge 可能显示 SmartScreen 提示。请核对文件来自项目网站或 GitHub 仓库的 Releases，再选择保留。 [GitHub Releases](https://github.com/wujiesixing/metatrader-analyzer/releases) · [Microsoft SmartScreen 说明](https://support.microsoft.com/zh-cn/edge/how-can-smartscreen-help-protect-me-in-microsoft-edge)

「登录系统后启动」「最小化到系统托盘」和「启动时检查更新」默认勾选。开启「自动启动选中的 MT4/MT5」后，打开 MetaTrader Analyzer Bridge 或点「启动桥接」时，程序会打开已勾选且尚未运行的终端。每个终端会加载自己的设置和已保存的登录状态。

首次打开 MetaTrader Analyzer Bridge 时，桥接处于停止状态。之后打开程序或登录系统时，会恢复上次成功启动或主动停止的状态。开启「最小化到系统托盘」后，桥接运行或停止时都显示托盘图标，最小化或关闭窗口会收进托盘。用托盘菜单的「退出」结束程序，下次启动会恢复退出前的桥接状态。

桌面程序发现新版本时，确认更新即可下载并校验新版程序。程序随后关闭，在原位置替换后重新打开。如果新版启动失败，更新器会尝试恢复旧程序。文件名保持不变，程序内显示已安装的版本。使用 Wine 时，原启动器仍会在同一 Wine 前缀中打开桥接。

从 1.1.0 或更早版本升级时，需手动下载新版，从托盘退出旧程序，再打开新版。之后可在程序内更新。独立 Python 脚本和源码仍需手动更新。再次打开桌面程序会唤回已有窗口。手动移动程序后，从新位置打开并启动桥接即可更新自启动路径。

### 设置 MT4 读取器

1. 在桥接的「MT4/MT5 终端」列表勾选 MT4。能定位数据目录时，程序会自动安装内置读取器。如果提示选择目录，点击「设置 MT4 读取器」，并按提示选择对应的 MT4 终端。正确的目录见 MT4「文件 → 打开数据文件夹」。 [MT4 数据目录说明](https://www.metatrader4.com/en/trading-platform/help/userguide/start_comm)
2. 在每套要共享的 MT4 中，首次设置时在「导航器 → 指标」刷新列表，再手动把 **MetaTraderAnalyzerReader** 挂到一张图表。自己打开的终端和桥接程序启动的终端都按这一步操作。 [MT4 自定义指标说明](https://www.metatrader4.com/en/trading-platform/help/autotrading/custom_indicators/custom_indicators_setup)
3. 确认 MT4 登录了要读取的账户。在「账户历史」中选择「全部历史」，以读取终端可用的完整历史。读取期间保持终端和读取器图表运行。 [MQL4 历史范围说明](https://docs.mql4.com/en/trading/ordershistorytotal)

MT4 读取器是只读指标。它在本机定期发送心跳，让桥接判断读取器是否仍在运行、券商连接是否正常。只有桥接发起请求时才读取交易历史。

### 设置 MT5 连接

在每个要共享的 MT5 终端中，打开「工具 → 选项 → 社区」，勾选「与 Python 集成（Python integration）」，点「确定」。桥接使用这个接口读取当前账户和交易历史。「EA 交易」中的「禁止通过外部 Python API 自动交易」可以保持勾选，只读访问仍可使用。 [MT5 平台设置](https://www.metatrader5.com/zh/terminal/help/startworking/settings#community) · [MT5 Python 接口](https://www.mql5.com/en/docs/python_metatrader5)

如果应用设置后桥接仍无法读取正在运行的 MT5，请在适合重启时重新打开该终端。登录要共享的账户，再在网页点击「获取终端账户」。

### 登录系统后自动启动终端

1. 在运行终端的电脑上登录要读取的账户。希望终端启动后自动登录时，在终端内保存登录信息。
2. 在 MetaTrader Analyzer Bridge 的终端列表勾选要读取的终端，并开启「登录系统后启动」和「自动启动选中的 MT4/MT5」。
3. 点一次「启动桥接」保存设置并登记自启动。下次登录 Windows 时，MetaTrader Analyzer Bridge 会启动选中且尚未运行的终端，并恢复桥接的上次状态。希望下次登录时自动开始桥接，就在桥接运行时从托盘退出程序。等终端连上券商后，就能在网页读取账户。

如果 Windows 任务计划和 MetaTrader Analyzer Bridge 在登录时同时启动同一个终端，两边可能都查到终端尚未运行，并各发起一次启动。保留原任务时，取消 MetaTrader Analyzer Bridge 的「自动启动选中的 MT4/MT5」，保留「登录系统后启动」。MetaTrader Analyzer Bridge 可以先打开，等任务计划在同一 Windows 会话启动终端后，再识别终端。

### 在浏览器中读取账户

1. 打开网页的「连接 MT4/MT5」，分别填写桥接的「域名 / IP」和「端口」。本机访问时，默认值是 `127.0.0.1` 和 `8765`。浏览器询问时，允许此网站访问本机网络。 [Chrome 本地网络访问说明](https://developer.chrome.com/blog/local-network-access)
2. 把桥接程序中的配对码复制到网页，点「获取终端账户」。网页按终端顺序保存账户列表，并在获取到 **2 个及以上终端**时自动把它们归为一个默认账户组。获取后仅拉取轻量实时账户指标，页面即时可用。
3. 在侧栏的「分析数据」中切换账户组、已连接账户和导入的报告（导入的报告始终排在连接账户下方）。可在「设置 → 数据与分组」中新建、编辑或删除分组，允许同一账户同时加入多个组，也支持将导入的普通历史报告编入分组，删除分组不会删除成员数据；分组也可在「策略管理」独立配置策略规则（优先于成员规则，仅在组视图生效）。要添加另一台桥接的账户，填写对应的地址和配对码后重新获取。

桥接已识别的账户在终端离线时仍可能显示。如果列表缺少某个账户，请启动对应终端并登录，再获取终端账户。MT4 还需先在图表上挂载读取器。

「记住配对码」默认开启。成功连接后，浏览器按域名或 IP 与端口保存配对码。取消勾选可清除已保存的配对码，本次页面仍可继续使用。点「移除连接」可清除已保存的连接。MetaTrader Analyzer Bridge 只读获取选定终端的数据，账户登录和切换在终端中完成。通过其他设备访问时，终端会绑定勾选后首次通过验证的账户。终端换号后，取消勾选该终端，再重新勾选即可绑定新账户。

桥接启动中或运行时都可以勾选或取消勾选终端。取消后，网页无法继续从该终端读取数据。重新打开「连接 MT4/MT5」并点击「获取终端账户」可更新列表，浏览器已保存的历史仍可用于分析。

### 自动 HTTPS 证书原理

通过 `localhost` 或 `127.0.0.1` 等环回地址连接 MetaTrader Analyzer Bridge 时，桥接无需证书。MetaTrader Analyzer 网页可以照常使用原有的 HTTPS 地址。通过其他设备连接桥接时使用 HTTPS。自动签发时，Python `cryptography` 在运行桥接的电脑上生成 P-256 私钥和证书签名请求，Python `acme` 通过公网 TCP `80` 进行 HTTP-01 验证，由 Let's Encrypt 免费签发和续期。公网 IP 证书的有效期为 160 小时。私钥保存在运行桥接的电脑上。 [Let's Encrypt 签发原理](https://letsencrypt.org/how-it-works/) · [HTTP-01 验证](https://letsencrypt.org/docs/challenge-types/#http-01-challenge) · [IP 证书说明](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability/)

如果使用已有证书，选「使用已有 PEM 文件」，指定与域名或 IP 匹配、受浏览器信任的证书链及私钥。MetaTrader Analyzer Bridge 会重载这些路径下续期后的文件。交易数据从 MetaTrader Analyzer Bridge 直达浏览器，分析和历史保存在当前浏览器。

`localhost` 和 `127.0.0.1` 等环回地址无需配置入站防火墙。跨设备连接时，Windows 版可以为当前 MetaTrader Analyzer Bridge 程序放行配置的桥接端口。选择自动签发时，还会为签发和续期放行 TCP `80`。修改桥接端口、移动程序或升级时，Windows 可能要求重新授权。

通过 Wine 运行时，远程连接由宿主系统的防火墙管理。macOS 如提示允许 Wine 接收入站连接，请授权。Linux 需在启用的防火墙中放行桥接端口，使用自动签发时一并放行 TCP `80`。如果系统限制 Wine 监听 TCP `80`，可以把公网 TCP `80` 转发到宿主机上一个空闲的非特权端口，并在运行启动器时将 `METATRADER_ANALYZER_BRIDGE_HTTP01_PORT` 设为该端口。 [macOS 防火墙](https://support.apple.com/zh-cn/guide/mac-help/mh34041/mac) · [Linux 特权端口](https://docs.kernel.org/networking/ip-sysctl.html#ip-variables)

### 运行命令行脚本

使用 MT4 时，脚本找到数据目录后会自动安装内置读取器。安装后，首次设置时手动将 **MetaTraderAnalyzerReader** 挂到一张图表。需要手动安装时，可从连接弹窗下载「MT4 读取器」，放入终端的 `MQL4/Indicators` 目录。 [设置 MT4 读取器](#设置-mt4-读取器)

在「连接 MT4/MT5」中下载「Python 脚本」，然后在下载目录打开 PowerShell。可使用与桥接打包环境一致的 64 位 Windows Python 3.13。脚本监听 `127.0.0.1:8765`。将 `VERSION` 换成下载文件名中的版本号，将终端路径换成自己的安装位置。用多个 `--terminal` 参数指定多个终端，可重复填写 `--origin` 指定允许的网站。首次运行时，把命令行显示的配对码填入网页。脚本之后会沿用这个配对码，可用 `--reset-pairing-code` 重置。

```powershell
python -m pip install MetaTrader5==5.0.6231 uvicorn==0.55.0
python .\MetaTraderAnalyzerBridge.py --terminal "C:\Program Files (x86)\MetaTrader 4\terminal.exe" --terminal "C:\Program Files\MetaTrader 5\terminal64.exe"
```

## 刷新已连接的账户

网页默认开启两项自动更新。在「设置 → 自动更新与提醒」中，可以分别调整间隔或关闭更新。浏览器会保留你的选择。

| 更新项目 | 默认间隔 | 最短间隔 | 范围 |
| --- | --- | --- | --- |
| 账户数据 | 60 秒 | 30 秒 | 所有已保存的桥接及其已勾选终端的状态、结余、净值和浮动盈亏 |
| 交易历史 | 10 分钟 | 1 分钟 | 当前连接账户或当前分组内的连接账户，包含未平仓明细 |

标签页不可见、打开连接或导入弹窗时，定时更新暂停。导入的报告不参与自动更新。关闭自动更新后，仍可点击页面顶部对应的刷新图标手动更新。

各桥接独立返回数据，先返回的结果先显示。获取账户列表时只读取实时指标。首次同步交易历史时读取完整历史，后续优先增量同步，校验失败时重新读取完整历史。同步保留策略规则，出错时仍可查看上次保存的数据。

## 终端状态与邮件提醒

**桌面程序**打开时会检查已勾选的终端。程序在托盘中或桥接服务停止时也会继续检查。终端列表的状态列会显示运行、券商连接、账户登录和读取状态。远程终端当前账户与绑定账户不同时也会提示。如果正在运行的 MT5 无法读取，检查 [MT5 连接设置](#设置-mt5-连接)。如果 MT4 读取器未就绪，通过「设置 MT4 读取器」安装，再手动挂载到一张图表。图表上已有旧版时，先移除旧版。

**网页**点击「获取终端账户」时，可看到已勾选但暂时无法提供账户的终端异常。账户数据自动更新开启且标签页可见时，网页按设定间隔并发检查所有已保存桥接及其已勾选终端，并将全部桥接离线、配对码失效、终端异常和账户异常平铺显示。终端恢复或取消勾选后，对应的预警会消失。状态检查与账户实时数据均独立于交易历史刷新。

**邮件提醒**可按需开启。关闭网页后，只要桌面程序仍然打开，就会继续监控已勾选的终端。

1. 在「启动与运行」中，勾选「自动启动选中的 MT4/MT5」左侧的「终端异常时发送邮件」，打开「邮件提醒」窗口。
2. 填写邮箱服务商提供的 SMTP 服务器、端口和加密方式，以及发件邮箱、收件邮箱。需要认证时，填写 SMTP 用户名和邮箱授权码。
3. 点击「发送测试邮件」，在收件箱确认是否收到。点击「保存」后开启提醒。若点击「取消」或直接关闭设置窗口，提醒保持关闭。

取消勾选「终端异常时发送邮件」可关闭提醒，已保存的设置会保留。再次勾选会打开已保存的设置，点击「保存」后重新开启提醒。

授权码由当前 Windows 用户或 Wine 配置加密保存。邮件通知按终端分别计时，同一轮可合并发送。

- 同类异常连续满 1 分钟，下一次检查确认后发邮件。同一终端恢复前，每类异常只提醒一次。短暂异常仅在界面显示。
- 已成功发送异常邮件的终端连续正常满 1 分钟，发送一次恢复邮件。期间再次异常会重新计算恢复时间。“检查中”会中断连续计时。
- 取消勾选会停止监控并清除该终端的提醒记录。发送失败后等待 5 分钟，再根据最新状态重试。

## 备份与恢复数据

在「设置与备份 → 备份与恢复」中，「备份当前数据」导出当前选中的条目。保存了多份数据时，可用「备份全部数据」导出一个 JSON 文件。备份包含交易历史、资金流水、策略规则、账户设置和桥接关联。配对码独立保存，换浏览器或访问地址后可用原配对码重新连接。

点「恢复备份」可读取旧版单条目备份和新版 JSON 备份。网页会先校验文件，覆盖已有条目之前会请你确认。备份中没有包含的条目仍可继续使用。

## 分析交易

- 支持中英文表头，HTML 在本机解析并保留报告原有时间。
- MT4 以已平仓市价订单为统计来源，出入金单独计入资金流水。MT5 以已平仓持仓为统计来源，成交和订单用于补充开仓备注、余额变化与资金调整。只有成交时按开平仓成交还原持仓并合并部分平仓。缺少开仓记录的平仓成交仍计入盈亏，持仓方向由平仓方向反推，无法确认的开仓信息和反手成交的平仓手数留空。
- 在「账户总览」「交易记录」「资金流水」「绩效分析」和「策略相关性」查看已加载账户的数据。筛选项支持日期、品种、策略、方向和星期。
- 可将筛选后的交易导出为 Excel，交易原始备注和归类后的策略分别保存。也可打印或保存 PDF。在「设置与备份 → 已保存的数据」可以删除报告条目，或清除已连接账户的交易。连接账户清除后会保留条目、连接、账户设置和策略规则，点击「刷新终端数据」即可重新读取。「清除全部数据」会按条目的来源执行对应操作。

历史持仓号与开仓订单关联，用于获取策略备注。止损和止盈的平仓备注不参与策略匹配。原报告未提供 Magic 时保留为空。

### 策略归类与相关性

1. 打开「策略管理」，填写策略名称，再展开「备注前缀」。搜索开仓备注并勾选一条或多条记录。「全选当前结果」会勾选当前显示的匹配项。选好后点「完成」，再点「保存规则」。
2. 打开「策略相关性」，用「开始日期」和「结束日期」限定统计范围，两端日期均计入。「净盈亏」按平仓日期筛选，「开仓重合度」按可确认的开仓日期筛选，并包含未平仓持仓。「交易品种」和「策略」支持多选，并联动缩小可选范围。筛选项留空会包含全部可选值。分组可选择策略、品种或策略与品种。点「重置相关性设置」可恢复默认设置。
3. 「净盈亏」默认采用 Spearman、按日统计，最少 **5** 个共同周期。Spearman 和 Pearson 的「最少共同周期」可输入 **3 或更大的整数**。「盈亏方向」的「最少可比周期」可输入 **1 或更大的整数**。按 Enter 或离开输入框后重新计算。
4. 将鼠标移到矩阵单元格上，可以查看两组实际共同交易的周期数。拖动色条两端的滑块，可以查看指定数值范围内的格子。滑块上下限与矩阵格子使用相同的精度，系数最多两位小数，百分比最多一位小数。分组较多时，在矩阵内横向或纵向滚动可查看其他分组。组间没有计算结果时，图表上方会提示分组不足、共同周期不足或净盈亏无波动。需要按更长的周期比较时，在「统计周期」选择「按自然周」或「按自然月」。
5. 要比较开仓时间，选择「开仓重合度」。「开仓时间窗口」可选 1、5、15 分钟，1、4 小时或 1 天。「每组最少活跃窗口」默认 **30**，可输入任意正整数。

### 统计口径

- 净盈亏为利润加上带符号的手续费、库存费和费用。盈利因子为盈利交易净额之和除以亏损交易净额绝对值。最大回撤和恢复因子基于已平仓盈亏累计曲线，剔除出入金和持仓浮动盈亏。
- 账户余额曲线来自报告账本，或根据桥接成交和当前余额反推结算余额。信用单列。时间加权收益保留所选区间前的余额，剔除外部出入金后连乘各期收益。利息、手续费等计入余额变动。余额曲线与含浮动盈亏的净值快照分开显示。复合月均按覆盖的日历月份计算。
- 夏普优先使用余额账本中剔除出入金影响后的日收益率。按策略等条件筛选或缺少账本时，每日已平仓净盈亏除以交易曲线上该日的期初余额。样本内的空闲工作日按零收益计入，采用总体标准差、零无风险利率和 √252 年化。无法定义时显示破折号。
- 净盈亏矩阵按报告平仓日期汇总，可选按日、自然周（周一至周日）或自然月。每对分组只配对双方都发生过平仓交易的周期，有交易且净盈亏合计为零的周期也计入。样本不足或任一组净盈亏无波动时显示破折号。
- Spearman 在配对后的周期内分别对各组的净盈亏排名，并列取平均名次。Pearson 衡量两组净盈亏合计金额之间的线性关系。 [NIST 的 Spearman 定义](https://www.itl.nist.gov/div898/software/dataplot/refman2/ch2/rankcorr.pdf) · [R 的成对排名说明](https://stat.ethz.ch/R-manual/R-devel/library/stats/html/cor.html) · [SciPy 的 Pearson 定义](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.pearsonr.html)
- **盈亏方向一致率**是在双方净盈亏均非零的共同周期里，同盈或同亏的比例。一盈一亏也计入分母。只有一个可比周期时，0% 或 100% 只描述该周期。两个分组经常同时盈利或经常同时亏损时，一致率可能很高。Spearman 和 Pearson 使用共同周期内完整的净盈亏金额。
- 只有两个共同周期时，只要两组都有波动，Pearson 和 Spearman 的系数绝对值必为 1。基于少于 30 个共同周期的结果会标记为探索结果。 [SciPy 的两个样本情形说明](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.pearsonr.html)

- **开仓重合度**使用已导入的平仓和未平仓持仓的开仓时刻，按报告时钟划分固定窗口。可选 1、5、15 分钟，1、4 小时或 1 个自然日，默认 5 分钟。每对分组只比较双方已知开仓日期范围的交集，每组每窗最多计一次。两组各自达到活跃窗口门槛后，用匹配窗口数除以至少一组开仓的窗口数。 [Jaccard 相似度](https://docs.scipy.org/doc/scipy/reference/generated/scipy.spatial.distance.jaccard.html) · [MQL5 周期定义](https://www.mql5.com/en/docs/constants/chartconstants/enum_timeframes)
- 开仓重合度里的 **计入反向持仓** 默认开启，双方在同一窗口开仓即匹配。关闭时需要窗口内至少有一个共同开仓方向。两种设置都以至少一组开仓的窗口数为分母。图表显示开仓时间覆盖，时间含义不明确的记录跳过。 [MQL5 成交时间和进出类型](https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties)

币种切换只影响显示。

## 开源许可

本项目的原创代码和文档采用 [MIT 许可证](LICENSE)。第三方组件遵循各自的许可证。

分发原版、修改版或本项目的实质部分时，须一并保留 MIT 许可全文和版权声明。署名可写为 **MetaTrader Analyzer 由 wujiesixing 开发**，并附上[项目网站](https://wujiesixing.github.io/metatrader-analyzer)和 [GitHub 仓库](https://github.com/wujiesixing/metatrader-analyzer)。

---

[开发手册](docs/DEVELOPMENT_zh.md)
