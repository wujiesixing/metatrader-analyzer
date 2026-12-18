# MetaTrader Analyzer user guide

[Project home](../README.md) · [简体中文](USER_GUIDE_zh.md)

Analyze MetaTrader 4 and MetaTrader 5 trade history in your browser. Your trade history, account settings, strategy rules and instrument rules are saved in that browser.

## Contents

- [Quick start](#quick-start)
- [Import a report](#import-a-report)
- [Connect MT4/MT5](#connect-mt4mt5)
  - [Set up MetaTrader Analyzer Bridge](#set-up-metatrader-analyzer-bridge)
  - [Set up the MT4 reader](#set-up-the-mt4-reader)
  - [Set up the MT5 connection](#set-up-the-mt5-connection)
  - [Start terminals automatically at sign-in](#start-terminals-automatically-at-sign-in)
  - [Read accounts in the browser](#read-accounts-in-the-browser)
  - [How automatic HTTPS works](#how-automatic-https-works)
  - [Run the Python script](#run-the-python-script)
- [Refresh a linked account](#refresh-a-linked-account)
- [Terminal status and email alerts](#terminal-status-and-email-alerts)
- [Back up and restore data](#back-up-and-restore-data)
- [Analyze trades](#analyze-trades)
  - [Slippage](#slippage)
  - [Map broker symbols](#map-broker-symbols)
  - [Group and compare strategies](#group-and-compare-strategies)
  - [How statistics are calculated](#how-statistics-are-calculated)
- [License](#license)

## Quick start

Open the app and choose how to add your trade history. [MetaTrader Analyzer](https://wujiesixing.github.io/metatrader-analyzer/)

- **You have a report or want to export one.** Start with [Import a report](#import-a-report).
- **MT4 or MT5 is running on this computer or a Windows VPS.** Select **Connect MT4/MT5** and follow the [MetaTrader Analyzer Bridge setup](#connect-mt4mt5).

The app selects the data you just loaded. In the sidebar, open **Overview** for a summary or **Trades** to check the individual records. Use **Analysis data** to switch between saved reports and terminal accounts.

## Import a report

1. Export the account history or strategy test you want to analyze from your desktop terminal.
   - **MT4**. Open **View → Terminal → Account History**. Right-click the list, select **All History** or a date range, then choose **Save as Report** or **Save as Detailed Report** to save an HTML file. [MT4 account history reports](https://www.metatrader4.com/en/trading-platform/help/overview/terminal/terminal_account_history)
   - **MT5**. Open **View → Toolbox → History**. Right-click to set the date range and use **Report** to save HTML or Excel where available. [MT5 history reports](https://www.metatrader5.com/en/terminal/help/trading_advanced/history_report)
   - **Strategy Tester**. After a single backtest, save the MT4 results or report as HTML. For MT5, use the test results to export a `ReportTester` file in HTML or Excel. [MT4 testing results](https://www.metatrader4.com/en/trading-platform/help/autotrading/tester/tester_results) · [MT5 strategy testing](https://www.metatrader5.com/en/terminal/help/algotrading/testing)
2. On MetaTrader Analyzer, select **Import report**, then choose or drop in the file. The app accepts `.xlsx`, `.xls`, `.csv`, `.html`, and `.htm`.
3. When the dialog closes, open **Trades** to verify your records. Imported files carry an **Imported report** label under **Analysis data**. An identifiable account report updates its previous import on reimport and keeps that entry's strategy and instrument rules. A bridge connection for the same account has its own entry. Reports without both the broker server and account number are saved as separate entries.

Strategy tester reports appear under **Analysis data** as separate entries marked **MT4 Backtest** or **MT5 Backtest**. The label stays with Excel exports and JSON backups when you import them again.

For a spreadsheet you prepared yourself, use **Download template** in the import dialog and keep its headers. Include the time (`Time` or open and close times), instrument (`Symbol`), side (`Type`, such as `buy` or `sell`), and `Profit`. Order number, volume, costs, Magic, comment, and prices are optional. The importer uses the first recognized worksheet.

## Connect MT4/MT5

### Set up MetaTrader Analyzer Bridge

1. On the website, select **Connect MT4/MT5** and download MetaTrader Analyzer Bridge for the computer running the terminal. On Windows x64, open the downloaded EXE in the same Windows session as the terminals.
2. In **MT4/MT5 terminals**, check each terminal you want to share. Use the checkbox in the first column header to select or clear the list. Closed terminals can be selected in advance. On a remote bridge, the account becomes available on the website after the terminal starts and MetaTrader Analyzer Bridge verifies the signed-in account. To add a missing installation, select **Add terminal** and choose `terminal.exe` for MT4 or `terminal64.exe` for MT5. Use a separate installation folder for each running terminal.
3. Set **Bridge address (domain / IP)** and **Port**. The address identifies the computer running MetaTrader Analyzer Bridge and must be reachable from the viewing browser. **HTTPS certificate** appears for remote addresses.

   | Browser location | Bridge address | Port | HTTPS certificate |
   | --- | --- | --- | --- |
   | Same computer as the terminal | `localhost`, `127.0.0.1`, or blank | `8765` or blank | No setup needed |
   | Another computer, such as a Windows VPS | The reachable domain or IP of the computer running MetaTrader Analyzer Bridge | A free port, for example `8443` | **Automatic (Let's Encrypt)** or **Existing PEM files** |

4. Under **Allowed website addresses**, enter the address you open to use MetaTrader Analyzer. Separate multiple addresses with commas. Use `*` by itself to allow requests from any website. A valid pairing code is still required. List only the websites you use for tighter access control.
5. Select **Start bridge** in the upper-right corner of the **Connection** panel, next to its title. Follow any Windows firewall prompt and, for automatic HTTPS, accept the Let's Encrypt subscriber agreement. The bridge port has its own guidance below **Port**. For remote access, also allow that port in your VPS firewall or router. The automatic certificate option shows the public TCP `80` requirement for verification.

The bridge matches the website's scheme, host and port. Pages at the same origin share one entry. The published build fills in the live website address.

MetaTrader Analyzer Bridge automatically generates a pairing code on first use, protects it for the current Windows user, and reuses it across restarts. To replace it, stop the bridge and select **Reset** next to **Pairing code**. [Windows Data Protection API](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)

| Platform | Open MetaTrader Analyzer Bridge |
| --- | --- |
| Windows x64 | Double-click the downloaded `.exe`. It includes Python and the bridge dependencies. |
| macOS (Wine preview) | Extract the downloaded ZIP and open `MetaTraderAnalyzerBridge.command`. Use a 64-bit Wine environment that runs your terminals. |
| Linux (Wine preview) | Extract the downloaded `.tar.gz`. Run `MetaTraderAnalyzerBridge.desktop` or `MetaTraderAnalyzerBridge.sh` as a program in the same 64-bit Wine prefix as your terminals. |

The launcher selects the standard MT5 prefix when both prefixes are installed. To connect to MT4 in a separate prefix, or use a custom Wine installation, set `WINEPREFIX` and `METATRADER_ANALYZER_BRIDGE_WINE`. [MT4 for macOS](https://www.metatrader4.com/en/trading-platform/help/userguide/install_mac) · [MT4 for Linux](https://www.metatrader4.com/en/trading-platform/help/userguide/install_linux) · [MT5 for macOS](https://www.metatrader5.com/en/terminal/help/start_advanced/install_mac) · [MT5 for Linux](https://www.metatrader5.com/en/terminal/help/start_advanced/install_linux)

**Download safety**  Edge may flag an uncommon download based on its reputation. If Defender detects a Trojan or blocks a threat, stop the installation and leave the file quarantined or removed. Do not restore it or disable protection. Report the detection name, time, download URL and version to the maintainer. Keep account details, pairing codes and VPS information private. [Microsoft Protection History](https://support.microsoft.com/en-us/windows/security/windows-security/protection-history-in-the-windows-security-app) · [Submit a detection for review](https://learn.microsoft.com/defender-xdr/submission-guide)

**Start at sign-in**, **Minimize to tray**, and **Check for updates at startup** are enabled by default. Turn on **Start selected MT4/MT5** to open the selected terminals that are closed when you open MetaTrader Analyzer Bridge or select **Start bridge**. Each terminal loads its saved settings and sign-in.

The bridge starts in the stopped state on first use. Later launches restore the last successful start or explicit stop, including at sign-in. With **Minimize to tray** enabled, the icon is available as soon as MetaTrader Analyzer Bridge opens, whether the bridge is running or stopped. Minimizing or closing the window sends it to the tray. Choose **Exit** from the tray menu to quit MetaTrader Analyzer Bridge and keep the saved bridge state for the next launch.

Select **Check for updates** at the bottom right of the desktop app at any time, even after choosing **Later** or disabling startup checks. Select **Update now** to download the new executable. The app verifies its SHA-256 against the download manifest, replaces the executable in place and restarts. If startup fails, the updater attempts to restore the previous executable. On Wine, the existing launcher continues to use the same prefix. A matching checksum confirms that the download matches the manifest. It cannot establish that the file is safe.

The v2 updater checks for free space on the executable and temporary storage volumes before downloading and installing. If both folders are on the same volume, it combines their requirements. If space is low, it keeps the current version. Free space on the indicated drive and retry.

If the app has no built-in updater, close it from the tray, then download and open the latest version. Update the standalone Python script and source checkout manually. A second launch of the desktop app brings the existing window forward. After manually moving the executable, open it from its new location and start the bridge to update the sign-in path.

### Set up the MT4 reader

1. Check the MT4 terminal in **MT4/MT5 terminals**. The bridge installs its bundled reader when it can identify that terminal's data folder. If it asks for a folder, click **MT4 reader setup** and choose the MT4 terminal if prompted. MT4 shows its current data folder under **File → Open Data Folder**. [MT4 data folders](https://www.metatrader4.com/en/trading-platform/help/userguide/start_comm)
2. In each MT4 terminal you want to share, refresh **Navigator → Indicators** and manually attach **MetaTraderAnalyzerReader** to one chart on first use. Follow this step whether you opened the terminal yourself or the bridge started it. [MT4 custom indicators](https://www.metatrader4.com/en/trading-platform/help/autotrading/custom_indicators/custom_indicators_setup)
3. Sign in to the account you want to share. Under **Account History**, select **All History** for the full history available to the terminal. Leave the reader chart and terminal open while reading the account. [MQL4 history scope](https://docs.mql4.com/en/trading/ordershistorytotal)

**Upgrading to v2** — Update the bridge first and install the new reader through **MT4 reader setup**. In each selected MT4 terminal, remove the previous indicator from the chart, refresh **Navigator → Indicators**, and attach reader **2.00** to one chart. Replacing the file alone can leave the previous reader running on the chart. If the app warns about an outdated reader, reattach the new indicator to sync history even if the live balance is still visible.

The MT4 reader is a read-only indicator. It sends local heartbeats so the bridge can check the reader and broker connection. It scans history only on request. Large histories transfer one page at a time, waiting for the bridge to consume each page before sending the next.

### Set up the MT5 connection

In each MT5 terminal you want to share, open **Tools → Options → Community**, enable **Python integration**, and select **OK**. The bridge uses this interface to read the current account and its history. Read-only access works with **Disable automatic trading through the external Python API** enabled under **Expert Advisors**. [MT5 platform settings](https://www.metatrader5.com/en/terminal/help/startworking/settings#community) · [MT5 Python interface](https://www.mql5.com/en/docs/python_metatrader5)

If the bridge still cannot read a running MT5 terminal after you apply the setting, reopen that terminal when it is safe to restart it. Sign in to the account you want to share, then select **Get terminal accounts** again in the browser.

### Start terminals automatically at sign-in

1. On the computer running the terminals, sign in to the accounts you want available and save the login details in the terminal if you want the terminals to sign in automatically.
2. In MetaTrader Analyzer Bridge, check those terminals. Enable **Start at sign-in** and **Start selected MT4/MT5**.
3. Select **Start bridge** once to save the selection and register startup. At the next Windows sign-in, MetaTrader Analyzer Bridge starts any selected terminals that are closed and restores the saved bridge state. Leave the bridge running when you quit MetaTrader Analyzer Bridge if you want it to start at the next sign-in. Wait for the terminals to connect before choosing an account in the browser.

If Windows Task Scheduler and MetaTrader Analyzer Bridge both start the same terminal installation at sign-in, both can see it as stopped and try to start it. To keep the existing task, clear **Start selected MT4/MT5** in MetaTrader Analyzer Bridge and keep **Start at sign-in** enabled. MetaTrader Analyzer Bridge can start first and discover the terminal when the scheduled task opens it in the same Windows session.

### Read accounts in the browser

1. Open **Connect MT4/MT5**. Enter the bridge's **Domain / IP** and **Port** in the corresponding fields. For the same computer, the form starts at `127.0.0.1` and `8765`. If the browser asks for permission to access the local network, allow it for this site. [Chrome local network access](https://developer.chrome.com/blog/local-network-access)
2. Copy the bridge's **Pairing code** into the website and select **Get terminal accounts**. The browser saves accounts in terminal order and creates an automatic group for a connection with **two or more distinct accounts**. This step fetches live metrics only. It does not download trade history.
3. Use **Analysis data** in the sidebar to switch between groups, accounts, and reports. To add accounts from another bridge, repeat these steps with its address and pairing code.

Accounts already identified by the bridge can appear while their terminals are offline. To discover a missing account, start its terminal, sign in, and get the accounts again. For MT4, first make sure the reader is attached to a chart.

**Remember pairing code** is on by default. The browser stores codes per address and port after successful pairing. Clear the checkbox to erase the saved code and keep using it in the current page session, or select **Remove connection** to clear the saved connection. MetaTrader Analyzer Bridge reads the selected terminals and their history. Sign in and change accounts directly in the terminal.

**A selected terminal automatically shares the next account you sign in to**, for both local and remote connections. Uncheck the terminal before switching if you want to keep the next account private. Once the bridge confirms the new login, it updates the binding. The previous account keeps its own history and rules.

The website identifies each connected account by **platform (MT4 or MT5), broker server, and account number**. The same account on multiple terminals or bridges shares one history, display name, and set of strategy and instrument rules. Imported reports remain separate.

If several selected terminals on one bridge use the same account, it appears once. The bridge checks each terminal independently. If a read fails before the transfer begins, it can try another selected terminal for that account. An interrupted transfer is discarded. A temporarily unconfirmed login leaves other terminals free to update.

Manage accounts and groups in **Settings → Data & groups**. Both types of groups can have their own rules under **Strategy** and **Instrument**. These rules apply only in the group view.

- **Automatic groups** follow one connection. Account refresh syncs membership with the accounts on selected terminals and reports additions and removals. A temporary disconnect or unreadable login preserves the previous member. To sync immediately, select **Get terminal accounts** or **Update members** in **Settings → Data & groups**. Trade history refresh leaves membership unchanged. You cannot rename, edit or delete automatic groups directly. Removing a connection dissolves its group.
- **Manual groups** can combine accounts from different connections, statements and backtests. An account can belong to several groups. You can rename a manual group, change its members or delete the group while keeping the underlying data.
- **Clear data** clears a linked account's history and keeps its connection, settings, strategy rules and instrument rules. If there is no history, **Remove local record** deletes the account's local settings and rules and removes it from groups after confirmation. The terminal selection stays unchanged. The next account refresh restores selected accounts to the list and their automatic group.
- **Delete** removes an imported report or an account no longer shared by any connection, including its local data.

### How automatic HTTPS works

MetaTrader Analyzer Bridge needs no certificate at a loopback address such as `localhost` or `127.0.0.1`. MetaTrader Analyzer can still open from its usual HTTPS website. For an address reached from another device, MetaTrader Analyzer Bridge uses HTTPS. In automatic mode, Python `cryptography` generates the P-256 private key and certificate signing request on the bridge computer. The Python `acme` client requests issuance and renewal from Let's Encrypt via HTTP-01 on public TCP `80`. Let's Encrypt issues and renews certificates for free. Public IP certificates last 160 hours. The private key stays on the bridge computer. [How Let's Encrypt works](https://letsencrypt.org/how-it-works/) · [HTTP-01 verification](https://letsencrypt.org/docs/challenge-types/#http-01-challenge) · [IP certificates](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability/)

For **Existing PEM files**, select a browser-trusted certificate chain for the address and its matching private key. MetaTrader Analyzer Bridge reloads renewed files at those paths. Trade data goes directly from MetaTrader Analyzer Bridge to your browser, where analysis and saved history stay.

Connections through `localhost` or `127.0.0.1` need no inbound firewall rule. On Windows, MetaTrader Analyzer Bridge can allow its executable on the configured remote bridge port. With automatic HTTPS, it also allows TCP `80` for issuance and renewal. Permission may be needed when you change the bridge port, move the executable, or upgrade it.

With Wine, remote access uses the host's firewall. On macOS, allow incoming connections for Wine if prompted. On Linux, allow the bridge port in the active firewall, and TCP `80` if you use automatic certificates. If your system restricts Wine from listening on TCP `80`, you can forward public TCP `80` to a free unprivileged port on the host and start the launcher with `METATRADER_ANALYZER_BRIDGE_HTTP01_PORT` set to that port. [macOS firewall](https://support.apple.com/guide/mac-help/block-connections-to-your-mac-with-a-firewall-mh34041/mac) · [Linux privileged ports](https://docs.kernel.org/networking/ip-sysctl.html#ip-variables)

### Run the Python script

For MT4, the script installs its bundled reader when it can identify the data folder. Once installed, manually attach **MetaTraderAnalyzerReader** to one chart for first-time setup. If installation needs to be done manually, download **MT4 reader** from the connection dialog and place it in the terminal's `MQL4/Indicators` folder. [MT4 reader setup](#set-up-the-mt4-reader)

Download **Python script** from **Connect MT4/MT5** and open PowerShell in the download folder. Use 64-bit Python 3.13 on Windows, as used for the packaged bridge. The script listens on `127.0.0.1:8765`. Use your own terminal paths. Repeat `--terminal` for additional terminals or `--origin` for additional allowed websites. Use the pairing code printed on first launch to connect from the website. The script reuses its code on later launches. Use `--reset-pairing-code` to replace it.

```powershell
python -m pip install MetaTrader5==5.0.6231 uvicorn==0.55.0
python .\MetaTraderAnalyzerBridge.py --terminal "C:\Program Files (x86)\MetaTrader 4\terminal.exe" --terminal "C:\Program Files\MetaTrader 5\terminal64.exe"
```

## Refresh a linked account

Both automatic updates are enabled by default. In **Settings → Auto-refresh & notifications**, change each interval or turn either update off. Your browser remembers these preferences.

| Update | Default interval | Minimum interval | Scope |
| --- | --- | --- | --- |
| Account data | 60 seconds | 30 seconds | Automatic group membership, bridge and selected terminal status, balance, equity, and floating P/L |
| Trade history | 10 minutes | 1 minute | The current linked account or linked members of the current group, including open positions |

Scheduled updates pause while the tab is hidden or the connection or import dialog is open. Returning to the page runs one round of due updates. Imported reports stay unchanged. The refresh icons at the top of the page work even when automatic updates are off.

**Get terminal accounts** requests the account list, status and live metrics only. Switching accounts or groups shows saved history first. If automatic history updates are on, the app separately syncs accounts that are new or due for refresh. Different bridges can sync in parallel. Each bridge processes group members one at a time. If a member fails to update, its saved history remains available.

Scheduled account checks monitor all saved connections for status and membership changes. Refreshing an automatic group or one of its members reads only from its own bridge. For a single account or manual group, the website tries connections in saved order until one succeeds. A connection failure moves the bridge to the end of the list. A failed history read affects only that account. Successful reads restore the original priority. If a bridge is busy, try again later. Switching bridges triggers a full history check.

- **Manual refresh** verifies all available trade history. Hover over the history refresh icon to see the last sync and last full check.
- **Automatic refresh** verifies the full history on first sync and on the first due refresh at least 24 hours after the last full check. Between full checks, it rechecks the 24 hours before the last saved event’s second, checks newer records and refreshes open positions. Verified unchanged data may be omitted from the transfer. Older corrections that leave totals and balances unchanged may only appear after a full check.
- **Validation** checks the account, time range, ticket IDs, record counts and balances. MT5 counts orders and deals separately. If a total is zero but the terminal returns records, the bridge rereads separate intervals and compares tickets and contents. MT4 counts closed trades and cash or credit entries, excluding cancelled pending orders. If an incremental merge fails validation, the site tries one full read.
- **Failed updates** preserve the account’s saved data, strategy rules and instrument rules. If the history range shrank, select **All History** in the terminal and retry. If a transfer was interrupted, refresh again. The browser saves only complete, verified results.

Use the v2 website, bridge and [MT4 reader](#set-up-the-mt4-reader) together. The first sync after upgrading, restoring a backup, restarting the bridge or changing terminals may require a full check. Large accounts can take longer.

## Terminal status and email alerts

**In the desktop app**, MetaTrader Analyzer Bridge checks selected terminals while the app is open, including in the tray and while the bridge server is stopped. The terminal list shows whether each terminal is running, connected to its broker, signed in, and readable. The “Account changed” status clears when the bridge confirms a new login. If a running MT5 terminal has a read issue, check [the MT5 connection settings](#set-up-the-mt5-connection). For an inactive MT4 reader, use **MT4 reader setup**, then manually attach the current reader to one chart. Remove the older copy from the chart first if one is attached.

**In the browser**, **Get terminal accounts** can show an issue for a checked terminal before its account is available. When account auto-refresh is on and the tab is visible, the site checks all saved bridges and their selected terminals concurrently at the configured interval, displaying all bridge, terminal, and account warnings flat without hiding offline bridges. Warnings clear on recovery or when you uncheck the terminal in the bridge. Status checks and live account updates run separately from trade history refresh.

**Email alerts** are optional and keep working when the browser is closed. Keep the desktop app open to monitor the selected terminals.

1. Under **Startup and behavior**, check **Send email on terminal issues** to the left of **Start selected MT4/MT5**. The **Email alerts** window opens.
2. Enter your mail provider’s SMTP host, port and encryption mode, along with the sender and recipient addresses. If your provider requires authentication, enter the SMTP username and app password.
3. Select **Send test email** and check the recipient’s inbox. Select **Save** to enable alerts. Selecting **Cancel** or closing the settings window leaves alerts off.

Uncheck **Send email on terminal issues** to turn off alerts and keep the saved settings. Check it again to review the saved settings, then select **Save** to turn alerts back on.

The app password is encrypted under the Windows user account or Wine profile. The bridge tracks each terminal separately and can group notifications in one email.

- A problem must persist in the same category for at least 1 minute. The next check confirms it before sending one email per category until recovery. Brief problems remain visible in the app.
- After a successful alert, the bridge sends one recovery email once the terminal has been healthy for 1 continuous minute. Another fault restarts the recovery timer. A “Checking” status interrupts either timer.
- Unchecking a terminal stops monitoring and clears its alert state. After an email failure, the bridge waits 5 minutes and checks the current state before retrying.

## Back up and restore data

Under **Settings → Backup and restore**, **Back up current data** exports the selected entry. **Back up all data** exports every saved entry and global rules in one JSON file, including accounts you have not opened in this session. The file includes trades, cash movements, strategy and instrument rules, account settings and bridge associations. It excludes pairing codes, sync tokens and raw sync data. Use your pairing code to reconnect after moving to another browser or site address.

Select **Restore backup** to recover an earlier single-entry backup or a current JSON backup. The app validates the file and asks before replacing matching entries. Entries absent from the backup remain available.

## Analyze trades

- Chinese and English report headers are supported. HTML reports are decoded locally and times are displayed as exported.
- MT4 history uses closed market orders for trade statistics and reads cash movements separately. MT5 uses closed positions for trade statistics. MT5 deals and orders supply opening comments, balance changes and cash flows. When a report has only deals, opening and closing deals reconstruct positions and combine partial closes. An exit deal without its opening record still contributes its reported result. Its position side is inferred from the close. Unknown opening details and the closed volume of an unmatched reversal are left blank.
- Use **Overview**, **Trades**, **Cash movements**, **Performance**, **Slippage**, and **Correlation** to analyze the loaded account. Date and weekday filters on **Trades** and **Slippage** use the closing time.
- In **Trades**, filter by net profit, loss or break-even. Search by account, position or order ID, symbol, strategy, comment or Magic number. In groups with multiple currencies, amounts are sorted within each currency and the export includes a currency column.
- Your browser remembers each table’s sort column and direction across accounts, groups, reports and pages. Each breakdown in **Performance** and **Slippage** keeps its own sort order. Click the same header again to reverse the order and a third time to restore the default. If the sorted column is hidden, the table temporarily uses its default order.
- **Performance** and **Slippage** each remember your last breakdown. **Performance** also remembers the chart view (Return, Balance or Drawdown). These choices apply across accounts, groups and reports in the same browser. Filters remain separate. If you selected **By account**, a single account or report shows **Combined** in Performance and **By symbol** in Slippage. Returning to a group restores **By account** unless you chose another breakdown.
- In **Performance**, select one rule-based strategy and choose **By strategy** to compare the original strategies in the chart and table. Select one mapped symbol and choose **By symbol** to compare the original broker symbols. Exports follow the table. Selecting multiple values or clearing the filter keeps the grouped names.
- When you split a **Performance** chart by account, strategy or instrument, the tooltip ranks values for the selected date from highest to lowest and highlights the line nearest the pointer. With at least two visible lines, click the plot to pin the tooltip and scroll the list. Hidden lines and cash flow markers do not count. While the tooltip is pinned, click any visible line to update the date and highlighted row. Click empty space in the chart or anywhere outside it to dismiss the tooltip.
- Export filtered trades as Excel with the original trade comment and resolved strategy in separate columns. Print the report or save it as a PDF. In **Settings → Data & groups**, delete individual reports or clear trades for linked accounts. Clearing a linked account keeps its entry, connection, settings, strategy rules and instrument rules. Use **Refresh trade history** to load its trades again. **Clear all data** applies each action to the corresponding entries.

The importer matches historical position tickets to opening orders for strategy comments. Closing stop-loss and take-profit comments are excluded from strategy matching. Magic stays blank when it is absent from the source.

### Slippage

Open **Analysis → Slippage** to compare entry and exit fills for an account, group or imported report. This page shares the history shown in **Trades** but keeps separate filters. It recalculates when history changes. Opening it makes no extra request to the bridge.

Use **Entry / exit** to include entries, exits or both. Group the details by symbol, strategy, account (for groups), month or hour. Searching the table leaves the summary cards unchanged. Select a column heading to sort. **Export results** includes matching rows from every page in the displayed order.

**Slippage** exports summary statistics. Excel exports from **Trades** omit reference prices and slippage. To preserve individual fills for later analysis, keep the original report or [save a JSON backup](#back-up-and-restore-data).

- For a linked account, select **Refresh trade history** to include the latest fills. If a group member fails to sync, its last saved history remains in use.
- For a buy, subtract the fill from the reference. For a sell, subtract the reference from the fill. Use the actual deal direction for exits. Positive is favorable. A buy stop at 4000 filled at 4000.35 has −35 points of slippage when one point equals 0.01.
- Stops and limits use their order price. Stop limits use the limit price after activation. Market orders need an explicit requested price. The comparison uses the same trade direction, so no extra spread is deducted. For MT5 bridge data, stop loss and take profit use the matching closing order price. The bridge cannot independently verify the position's stop levels at exit. MT4 statements and bridge history typically lack the original pending price. MT4 tester reports can supply matching placement, modification and fill events.
- **Slippage coverage** divides measurable samples by all selected sides of the filtered closed trades. For 100 trades, the denominator is 200 for both sides or 100 for one side. Favorable, zero and adverse percentages use the number of measurable samples as their denominator. Partial fills are weighted by volume. A missing reference or fills exceeding the total order volume exclude the affected side. Confirmed zero slippage counts in averages and percentages.
- **Average slippage** weights each measurable entry and exit equally within a symbol. Rows with inconsistent or unknown point sizes show price differences. Month and hour use closing time.
- **Impact coverage** divides samples with an estimated amount by samples with measurable slippage. The browser uses the signed price difference divided by tick size, multiplied by tick value per lot and filled volume. Contract data comes from sync time, so historical conversion rates may differ. After combining partial fills per side, positive and negative amounts are totaled separately and then added to give net impact. Totals exclude missing amounts and never combine currencies. Slippage is already reflected in fills and does not change reported net P&L.

### Map broker symbols

When brokers use different symbols for the same instrument, open **Management → Instrument**. New rules default to **All accounts and groups**. You can also select specific groups, accounts and reports. Under **Match conditions**, check `GOLD` and `XAUUSD.m`, enter `XAUUSD` as the instrument name and select **Create rule**. Filters, performance, correlation and slippage statistics will group these symbols with existing `XAUUSD` trades.

Each rule tests the original broker symbol. An exact match, prefix or suffix is enough. Matches are case-sensitive. Group rules take priority over member account rules, followed by global rules. The first matching rule in saved order wins within each scope. The resulting name is never matched again.

Search **Trades** by either name or hover over the instrument to see its original symbol. Excel exports keep the original **Symbol** and add **Mapped Symbol** when a rule changes a name. Prices, volumes and contract units stay unchanged.

### Group and compare strategies

In **Strategy**, **Active strategies** shows rules assigned directly to the selected account or group, plus global rules. **Other strategies** lists the rest. Each rule appears once. Empty tables are hidden. In a group view, group rules take priority, followed by member account rules and then global rules.

1. New strategy rules default to **All accounts and groups**. To narrow the scope, open **Scope** and search by group, account or server. You can check any combination of groups, accounts and imported reports. Checking a specific target turns off global scope. Selecting **All accounts and groups** clears individual selections. Use the edit button in a row to adjust the existing scope. If any target has a conflict, no changes are saved.
2. Under **Match conditions**, enter a prefix or suffix, or select a full opening comment for an exact match. **Select shown comments** only selects the full comments displayed. Any condition can match. Matching is case-sensitive and the first matching rule in each scope wins. Spaces count in prefixes and suffixes. The prefix `EA ` matches `EA GOLD` and excludes `EAGOLD`. The suffix ` FIXED` matches `BTC FIXED` and excludes `BTC_FIXED`. Exact matching ignores spaces at the start and end of the full comment. An exact match for `EA_1` excludes `EA_10`. Selecting a prefix or suffix fills in a blank strategy name. You can change it before saving.
3. In **Correlation**, use **Start date** and **End date** to select an inclusive date range. **Net P&L** filters by close date. **Opening overlap** filters by confirmed opening date and includes open positions. **Instruments** and **Strategy** support multiple selections and narrow each other's options. Leave a filter empty to include all available values. Choose a grouping by strategy, instrument, or both. Use **Reset correlation settings** to restore the defaults.
4. **Net P&L** starts with Spearman, daily aggregation, and **5** shared periods. **Minimum shared periods** accepts **3 or more** for Spearman and Pearson. For **P&L direction**, **Minimum comparable periods** accepts **1 or more**. Press Enter or leave the field to recalculate.
5. Hover over a cell to see how many periods the two groups share. Drag the handles on the color scale to show cells within a selected range. The limits and matrix cells use the same precision, with up to two decimal places for coefficients and one for percentages. Scroll horizontally or vertically inside a large matrix to see more groups. If the chart has no results between groups, check the message above it for too few groups, insufficient shared periods, or constant P&L. Select **Calendar week** or **Calendar month** to compare longer periods.
6. For opening times, select **Opening overlap** and set the **Opening window** to 1, 5 or 15 minutes, 1 or 4 hours, or 1 day. The separate **Minimum windows per group** field starts at 30 and accepts any positive whole number.

### How statistics are calculated

- Net P&L adds signed commission, swap and fees to trade profit. Profit factor divides gains on profitable closed trades by the absolute losses on losing trades. Maximum drawdown and recovery factor use the closed-trade P&L curve. This keeps deposits, withdrawals and unrealized losses out of the trade drawdown.
- The account balance chart uses the reported ledger or reconstructs settled balance from bridge deals and the current balance. Credit remains separate. For return calculations, the selected date range starts with the preceding balance and the return index compounds period returns after removing external deposits and withdrawals. Interest, commissions and other settled adjustments affect balance returns. This series measures settled balance, while the equity snapshot includes unrealized P&L. The monthly average is compounded over the calendar months spanned.
- Sharpe uses cash-flow-adjusted daily balance returns when the account ledger is available. Instrument, strategy, side and weekday filters use the selected closed trades. Their daily P&L is divided by the preceding balance on the trade curve, as it is for reports without a ledger. Idle weekdays within the sample contribute zero. The calculation uses population standard deviation, zero risk-free rate and √252 annualization. Undefined ratios appear as a dash.
- The P&L matrix sums closed-trade net P&L using the report's close dates, by day, calendar week (Monday to Sunday), or calendar month. Each pair uses periods in which both groups closed trades, including periods with zero net P&L from trades. Insufficient overlap and constant series appear as a dash.
- Spearman ranks each group's net P&L on the paired periods and uses average ranks for ties. Pearson compares the linear relationship between the original net P&L sums. [NIST on Spearman](https://www.itl.nist.gov/div898/software/dataplot/refman2/ch2/rankcorr.pdf) · [R on pairing and ranking](https://stat.ethz.ch/R-manual/R-devel/library/stats/html/cor.html) · [SciPy on Pearson](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.pearsonr.html)
- **P&L sign agreement** is the percentage of paired periods when both groups made a profit or both made a loss. Periods with zero net P&L in either group are excluded. A single comparable period gives 0% or 100% for that period. A high percentage can also reflect frequent profits or losses in both groups. Both amount correlations use all matched net P&L, including gains, losses and breakeven amounts.
- With only two paired observations, both Pearson and Spearman necessarily give a coefficient of magnitude one when both series vary. The app marks displayed results based on fewer than 30 periods as exploratory. [SciPy on the two-observation Pearson case](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.pearsonr.html)

- **Opening overlap** compares the opening times of imported closed and currently open positions. Fixed windows use the report clock. The choices are 1, 5, or 15 minutes, 1 or 4 hours, and 1 calendar day. The default is 5 minutes. Each pair is compared over the intersection of its groups' known opening date ranges. Each group contributes at most once per window. After each group meets the selected minimum active windows, the score is matching windows divided by windows active in either group. [Jaccard similarity](https://docs.scipy.org/doc/scipy/reference/generated/scipy.spatial.distance.jaccard.html) · [MQL5 chart periods](https://www.mql5.com/en/docs/constants/chartconstants/enum_timeframes)
- In Opening overlap, **Include opposite directions** is on by default. Openings in the same window count as a match. Turn it off to require at least one shared opening direction in that window. The denominator stays the number of windows active in either group. The chart reports timestamp coverage and skips records with ambiguous opening times. [MQL5 deal timestamps and entry types](https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties)

Currency selection changes display units.

## License

This project's original code and documentation are licensed under the [MIT License](../LICENSE). Third-party components are subject to their own licenses.

When redistributing the original project, a modified version, or a substantial portion, include the MIT license text and retain the copyright notice. To credit the original project, use **MetaTrader Analyzer by wujiesixing** with the [project website](https://wujiesixing.github.io/metatrader-analyzer) and the [GitHub repository](https://github.com/wujiesixing/metatrader-analyzer).

---

[Developer guide](DEVELOPMENT.md)
