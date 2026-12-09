#!/bin/sh

fail() {
    printf '%s\n' "$1" >&2
    if [ "$(uname -s)" = Darwin ]; then
        /usr/bin/osascript -e 'on run args' -e 'display alert "MetaTrader Analyzer Bridge" message (item 1 of args)' -e 'end run' "$1"
    elif command -v zenity >/dev/null 2>&1; then
        zenity --error --title="MetaTrader Analyzer Bridge" --text="$1"
    elif [ -t 0 ]; then
        printf '%s\n' 'Press Enter to close.'
        read -r ignored
    fi
    exit 1
}

base=$(CDPATH= cd "$(dirname "$0")" && pwd -P) || exit 1
program="$base/MetaTraderAnalyzerBridge.exe"
[ -f "$program" ] || fail 'Keep MetaTraderAnalyzerBridge.exe next to the launcher.'

mac_wine() {
    for app in "/Applications/MetaTrader $preferred.app" "$HOME/Applications/MetaTrader $preferred.app" /Applications/*MetaTrader*.app "$HOME"/Applications/*MetaTrader*.app; do
        [ -d "$app/Contents" ] || continue
        find "$app/Contents" \( -name wine64 -o -name wine \) -print 2>/dev/null |
            while IFS= read -r candidate; do
                if [ -f "$candidate" ] && [ -x "$candidate" ]; then
                    printf '%s\n' "$candidate"
                    break
                fi
            done
    done
}

find_wine() {
    if [ -n "$METATRADER_ANALYZER_BRIDGE_WINE" ]; then
        command -v "$METATRADER_ANALYZER_BRIDGE_WINE"
    elif [ "$system" = Darwin ]; then
        mac_wine | head -n 1
    else
        command -v wine || command -v wine64
    fi
}

system=$(uname -s)
case "$system" in
    Darwin)
        mt5="$HOME/Library/Application Support/net.metaquotes.wine.metatrader5"
        mt4="$HOME/Library/Application Support/net.metaquotes.wine.metatrader4" ;;
    Linux) mt5="$HOME/.mt5"; mt4="$HOME/.mt4" ;;
    *) fail 'This launcher is for macOS or Linux.' ;;
esac
default_prefix="$mt5"
if [ ! -f "$mt5/system.reg" ] && [ -f "$mt4/system.reg" ]; then
    default_prefix="$mt4"
fi
prefix="${WINEPREFIX:-$default_prefix}"
preferred=5
[ "$prefix" = "$mt4" ] && preferred=4
[ -f "$prefix/system.reg" ] && [ -d "$prefix/drive_c" ] ||
    fail 'MetaTrader Wine environment not found. Set WINEPREFIX to the prefix used by MT4 or MT5.'

wine=$(find_wine)
[ -n "$wine" ] && [ -x "$wine" ] ||
    fail 'Wine not found. Set METATRADER_ANALYZER_BRIDGE_WINE to the Wine executable used by your terminal.'

export WINEPREFIX="$prefix"
export METATRADER_ANALYZER_BRIDGE_WINE="$wine"
export METATRADER_ANALYZER_BRIDGE_HOST="$system"
export METATRADER_ANALYZER_BRIDGE_HOST_LAUNCHER="$base/$(basename "$0")"
export METATRADER_ANALYZER_BRIDGE_HOST_HOME="$HOME"
export METATRADER_ANALYZER_BRIDGE_HOST_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
export PATH="$(dirname "$wine"):$PATH"
exec "$wine" "$program" "$@"
