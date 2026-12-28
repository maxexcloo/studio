#!/bin/sh
# Runs the UI tests, or one named as ShellTests/testName, on the simulator SIMULATOR against a running fixture.
set -eu
cd "$(dirname "$0")/.."
result=$(mktemp -d)/result.xcresult
status=0
TEST_RUNNER_SERVER="${SERVER:-http://127.0.0.1:8901}" TEST_RUNNER_PASSWORDS="${PASSWORDS:-}" TEST_RUNNER_SIGN_ON="${SIGN_ON:-}" \
	taskpolicy -c utility xcodebuild -jobs 4 -project StudioWeb.xcodeproj \
	-scheme StudioWeb -destination "platform=iOS Simulator,name=${SIMULATOR:-iPhone Air}" -parallel-testing-enabled NO \
	-derivedDataPath "${DERIVED:-/tmp/studio-web-app/derived}" -resultBundlePath "$result" ${1:+-only-testing:"StudioWebUITests/$1"} \
	test ARCHS=arm64 2>&1 | grep -E "error:|Test Case.*(passed|failed)|TEST (SUCCEEDED|FAILED)" || status=$?
echo "Results: $result"
exit $status
