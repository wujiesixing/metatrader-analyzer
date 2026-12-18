# MetaTrader Analyzer developer guide

[简体中文](DEVELOPMENT_zh.md) · [User guide](USER_GUIDE.md)

## Contents

- [Version compatibility](#version-compatibility)
- [Develop the website](#develop-the-website)
- [Build MetaTrader Analyzer Bridge](#build-metatrader-analyzer-bridge)
- [Verify the MT4 reader](#verify-the-mt4-reader)
- [Publish to GitHub Pages](#publish-to-github-pages)
- [Publish a MetaTrader Analyzer Bridge release](#publish-a-metatrader-analyzer-bridge-release)
- [Project layout](#project-layout)

## Version compatibility

Develop, test, and release against the latest versions of the website, MetaTrader Analyzer Bridge, and the MT4 reader. Only this combination is supported. There is no requirement to support older code or applications.

When changing an API or data format, update the affected components, tests, and documentation together. Remove obsolete implementations and avoid compatibility branches or fallbacks for older versions.

### Bridge accounts and refresh

The 2.0.0 app and bridge use read-only protocol `2` and MT4 reader `2.00`. Both endpoints check the origin, pairing code and selected terminal scope. Disable HTTP caching. Keep existing user data and discard old protocol validators.

- Identify each account by platform, trimmed lower-case broker server and login string. The bridge handles terminal selection, account switches and retries between terminals. The browser identifies a connection by address and `bridgeId` and stores no terminal folders or terminal-to-login mapping.
- `GET /v2/sources` returns ordered accounts, per-terminal health and live metrics. List each account once. Put terminals awaiting their first confirmed identity in `pending`. Use `null` for unavailable `live` data. Only a complete roster replaces the connection’s membership and order. On a partial response, add confirmed accounts and apply explicit `removedAccountIds` only when `baseRosterRevision` matches the requested `X-Roster-Revision`. A failed request preserves membership.
- `GET /v2/accounts/{accountId}/sync` verifies history, positions and symbol specifications for one account. It leaves membership unchanged. Optional request headers are `X-Sync-Mode` (`auto` or `full`) and `X-Sync-Cursor` from the last committed sync. Require full verification on manual history refresh, a change of reader, a bridge restart, a missing or invalid cursor, or 24 hours since the last full check.
- Scope an automatic group and its members to its own connection. For individual accounts and manual groups, try connections in saved order. Deprioritize failed connections across accounts and failed account reads only on that route. Retry a busy bridge later. When switching sources, keep balances and cursors tied to their respective sources.

- When a stream fails with `retryFull: true`, discard every frame and retry once with `X-Sync-Retry: 1`, `X-Sync-Mode: full` and no cursor. A failed local delta reconciliation uses the same retry budget. Keep the previous data if verification fails again.

### Verify and store history

- Use terminal timestamps in milliseconds and string ticket IDs. Recheck the 24 hours before the last event’s second. For MT5, narrow the replacement range only after verifying the earlier portion, keeping the entire final second. MT4 sends the whole window when it changes. History supports `replaceAll`, `replaceWindow` (inclusive start, exclusive end) and `unchanged`. Positions independently use `replace` or `unchanged`. Read `verifiedScope` for the actual verification scope.
- Small batches use JSON. Larger batches use NDJSON records in the order `begin`, `part`, `end`. Limit each part to 2,000 rows and 1 MiB, each batch to 4,096 records and 256 MiB uncompressed. A network chunk may split a line or contain several. Check batch identity, sequence, schemas, digest and counts. Discard incomplete streams even after HTTP 200. Never splice results from different batches or terminals.
- Read MT5 orders and deals in time ranges and verify each table separately. If a reported zero conflicts with nonempty rows, reread independent intervals and compare tickets and contents. Reject nonzero count mismatches, missing rows, duplicates and changed contents. Reference symbol specifications by broker symbol. For MT4, distinguish the history pool size from the exported count of closed trades, cash and credit entries. Exclude cancelled pending orders.
- The bridge keeps bounded verification metadata in memory and no permanent trade history. The browser loads saved histories on demand. Verify identity, time range, tickets, counts and balances before committing the data and cursor. Load every entry in the backup scope, even when unopened in this session. Exclude pairing codes, cursors, binding revisions and raw sync caches.
- **Slippage** (`/slippage`) and **Trades** share trade history and keep independent filters. Recalculate slippage when the selected history changes. Opening the page must not trigger an extra bridge request or store a second copy of the data. Preserve execution details on import, sync and JSON backup. Omit them from the Trades table and its Excel export.
- In the pinned MetaTrader5 Python SDK 5.0.6231, [TradeDeal](https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py) includes the deal reason but omits MQL5's [`DEAL_SL` and `DEAL_TP`](https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties). For protective exits use the reason and specified price of the matching closing order. Never infer a missing level from opening stops, comments or fills. Check `MetaTrader5.TradeDeal.__match_args__` offline when upgrading the SDK.

## Develop the website

The site uses Vue, TypeScript, Vite, ECharts, and SheetJS. Use Node.js 22.12 or later in the 22.x line, matching GitHub Actions, and the pnpm version specified in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm run dev
pnpm run typecheck
pnpm test
```

Vite serves the development site at [http://127.0.0.1:5173/](http://127.0.0.1:5173/). On a source checkout without packaged downloads, the development server can serve the Python script with the bundled MT4 reader. Package the four production downloads before building the static site. `pnpm run build` defaults to `/metatrader-analyzer/`, validates the bridge manifest and writes `dist/`. SheetJS is downloaded when installing dependencies and bundled with the site.

## Build MetaTrader Analyzer Bridge

Build the MetaTrader Analyzer Bridge downloads on Windows x64 with Python 3.13. Each build writes the Windows executable, macOS and Linux Wine packages, Python script, and release manifest to `public/bridge-downloads/`. The manifest records the Windows executable's SHA-256. The site build and Release workflow verify it against the packaged file. The packager defaults to production, and the Pages and Release workflows use that profile.

```powershell
python -m pip install --only-binary=:all: -r bridge/requirements-build.txt
python -m unittest discover -s tests/python -p "test_*.py"
python scripts/package_bridge.py
pnpm run build
```

Production packages prefill the published site under **Allowed website addresses**. To connect the same build to local Vite, include `http://127.0.0.1:5173/` in the site's allowed origins in the bridge, or pass `--origin http://127.0.0.1:5173/` to the Python script.

## Verify the MT4 reader

The desktop bridge, Python script, and website ship `bridge/mt4/MetaTraderAnalyzerReader.ex4`. After editing the source, run the MT4 installation's `metaeditor.exe` with `/compile:"<absolute path to a clean copy of MetaTraderAnalyzerReader.mq4>" /log`. Check the compilation log for errors and warnings, then replace the repository's `.ex4` before packaging. CI bundles the compiled reader. Production users attach it manually on first use. [MetaEditor command-line compiler](https://www.metatrader5.com/en/metaeditor/help/beginning/integration_ide)

The reader sends a heartbeat every 4 seconds and immediately on changes in identity, connectivity or record counts. Reject a heartbeat older than 12 seconds or predating the terminal process. Requests carry a random nonce, start time in seconds and page number. The bridge requests the next page only after consuming the previous page. Heartbeats continue while the reader waits. Cap each page at 2,000 rows and 1 MiB. Stop and clean up on 30 seconds without progress, a 5-minute total timeout, account changes or failed validation.

On Windows, run the startup smoke test against a local MT4 installation before releasing. Use the path to the MT4 executable on the test machine.

```powershell
python tests/integration/mt4_startup_smoke.py --terminal "C:\Program Files (x86)\MetaTrader 4-2\terminal.exe"
```

Repeat `--terminal` to test additional installations. Add `--reader` with the path to a freshly compiled `.ex4` to test it before replacing the release asset. The test starts clean portable copies with a test-only chart template and verifies that the reader loads and initializes. It uses stock sample data and runs without logging in. The stock GitHub runner omits this test because it has no MT4 installation. [MT4 startup configuration](https://www.metatrader4.com/en/trading-platform/help/service/start_conf_file)

## Publish to GitHub Pages

In the repository, open **Settings → Pages** and set **Build and deployment → Source** to **GitHub Actions**. A push to `main` starts **Build and release MetaTrader Analyzer Bridge**, which sends the downloads to the separate **Deploy to GitHub Pages** workflow. To run it manually, select **Actions → Build and release MetaTrader Analyzer Bridge → Run workflow** and choose `main`. When `deploy` succeeds, **Settings → Pages** shows the site address. [GitHub Pages publishing source](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

If `build-site` succeeded and `deploy` failed, use **Re-run jobs → Re-run failed jobs** while the `github-pages` artifact is available. Once the artifact expires, start a new run with **Run workflow**.

## Publish a MetaTrader Analyzer Bridge release

Push website-only changes to `main` to deploy them to Pages. Create a release tag when publishing a new Bridge desktop or standalone version.

Use `A.B.C` for releases. Increment `A` for major changes such as replacing core architecture or changing compatibility, `B` for new features and improvements, and `C` for bug fixes. Reset the fields to the right of the incremented field to zero.

Update the version in both `package.json` and `bridge/branding.py` before releasing. After pushing the release commit to `main`, tag that commit with the matching `vA.B.C`. In PowerShell, read the current version from `package.json`.

```powershell
$releaseVersion = node -p "require('./package.json').version"
git tag "v$releaseVersion"
git push origin "v$releaseVersion"
```

**Build and release MetaTrader Analyzer Bridge** tests and builds the bridge, uploads the four downloads to a draft, then publishes it under **Releases**. A rerun can finish a draft after an upload failure. Once the release is published, reruns check that the downloads are present. Use a new version and tag when releasing updated packages. [GitHub CLI release documentation](https://cli.github.com/manual/gh_release_create)

| Platform | Release file |
| --- | --- |
| Windows x64 | `MetaTraderAnalyzerBridge.exe` |
| macOS with Wine | `MetaTraderAnalyzerBridge-macOS-Wine.zip` |
| Linux with Wine | `MetaTraderAnalyzerBridge-Linux-Wine.tar.gz` |
| Windows x64 with Python | `MetaTraderAnalyzerBridge.py` |

## Project layout

| Directory | Contents |
| --- | --- |
| `src/` | Web app. The import and connection dialogs are in `components/import/`. The `lib/` subdirectories cover analytics, report parsing, and MT4/MT5 connections. |
| `bridge/local/` | Desktop bridge, standalone Python script, and Wine launchers. |
| `bridge/remote/` | Authenticated read-only bridge, terminal readers, and automatic HTTPS certificates. |
| `bridge/mt4/` | Source and compiled MT4 read-only indicator and installer. |
| `public/` | Brand assets and generated bridge downloads served by the site. |
| `scripts/` | MetaTrader Analyzer Bridge packaging and release publishing. |
| `tests/web/`, `tests/python/` | Web app tests and Python bridge tests. |
| `tests/integration/` | Isolated command-line startup smoke test for the production MT4 reader. |
