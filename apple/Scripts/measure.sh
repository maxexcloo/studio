#!/bin/sh
# Counts late frames in a release build on this Mac's fastest display: each scroll by itself, and whatever
# calls Meter.watch. `measure.sh http://127.0.0.1:8799` scrolls the gallery; more arguments go to the app.
set -eu
cd "$(dirname "$0")/.."
server=$1
shift
derived=${DERIVED:-/tmp/studio-app/derived-measure}
xcodebuild -project Studio.xcodeproj -scheme Studio -configuration Release -destination platform=macOS \
	-derivedDataPath "$derived" -quiet build ARCHS=arm64 'SWIFT_ACTIVE_COMPILATION_CONDITIONS=MEASURE DEBUG'
derived=$(cd "$derived" && pwd -P)
app="$derived/Build/Products/Release/Studio.app/Contents/MacOS/Studio"
log=$(mktemp)
log stream --style compact --predicate 'subsystem == "com.excloo.studio.meter"' >"$log" &
stream=$!
sleep 1
open -g -n "${app%/Contents*}" --args -ApplePersistenceIgnoreState YES -connect "$server" -meter-scroll YES "$@"
sleep 3
id=$(pgrep -n -f "$app")
sleep 25
kill "$stream"
kill "$id"
# Other copies of the app log here too.
grep -F "[$id:" "$log" | grep -o 'METER.*'
