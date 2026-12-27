#!/bin/sh
# Builds the app for a simulator (ios, by default) or this Mac (mac), printing only errors and warnings.
set -eu
cd "$(dirname "$0")/.."
case ${1:-ios} in
ios) to='generic/platform=iOS Simulator' ;;
mac) to='platform=macOS' ;;
esac
log=$(mktemp)
if xcodebuild -project Studio.xcodeproj -scheme Studio -configuration "${2:-Debug}" -destination "$to" \
	-derivedDataPath "${DERIVED:-/tmp/studio-app/derived}" -quiet build ARCHS=arm64 >"$log" 2>&1; then
	grep -E 'warning:' "$log" | sort -u || true
	echo Built
else
	grep -E 'error:|warning:' "$log" | sort -u || tail -30 "$log"
	exit 1
fi
