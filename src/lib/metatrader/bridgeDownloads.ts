const packagePrefix = 'MetaTraderAnalyzerBridge'

export function bridgePackageNames() {
  return {
    windows: `${packagePrefix}.exe`,
    mac: `${packagePrefix}-macOS-Wine.zip`,
    linux: `${packagePrefix}-Linux-Wine.tar.gz`,
    python: `${packagePrefix}.py`,
  }
}
