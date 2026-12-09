import { version } from '../../../package.json'

const packagePrefix = 'MetaTraderAnalyzerBridge'

export function bridgePackageNames(release = version) {
  return {
    windows: `${packagePrefix}-Windows-x64-${release}.exe`,
    mac: `${packagePrefix}-macOS-Wine-${release}.zip`,
    linux: `${packagePrefix}-Linux-Wine-${release}.tar.gz`,
    python: `${packagePrefix}-Python-${release}.py`,
  }
}
