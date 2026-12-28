#!/bin/sh
# Archives the app for iPhone and iPad (ios) or the Mac (mac) and uploads it to TestFlight for internal testers.
# Xcode makes the certificates and profiles itself with the App Store Connect key, whose contents stay in a file.
# Needs APPLE_TEAM_ID, APP_STORE_CONNECT_ISSUER_ID, APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_KEY and BUILD.
set -eu
: "${APPLE_TEAM_ID:?}" "${APP_STORE_CONNECT_ISSUER_ID:?}" "${APP_STORE_CONNECT_KEY_ID:?}" "${APP_STORE_CONNECT_KEY:?}" "${BUILD:?}"
cd "$(dirname "$0")/.."
case $1 in
ios) to='generic/platform=iOS' ;;
mac) to='generic/platform=macOS' ;;
*) exit 2 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077
printf '%s' "$APP_STORE_CONNECT_KEY" >"$work/key.p8"
unset APP_STORE_CONNECT_KEY
cat >"$work/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>destination</key><string>upload</string>
	<key>manageAppVersionAndBuildNumber</key><false/>
	<key>method</key><string>app-store-connect</string>
	<key>signingStyle</key><string>automatic</string>
	<key>teamID</key><string>$APPLE_TEAM_ID</string>
	<key>testFlightInternalTestingOnly</key><true/>
</dict>
</plist>
PLIST
signed() {
	xcodebuild "$@" -quiet -allowProvisioningUpdates -authenticationKeyPath "$work/key.p8" \
		-authenticationKeyID "$APP_STORE_CONNECT_KEY_ID" -authenticationKeyIssuerID "$APP_STORE_CONNECT_ISSUER_ID"
}
signed archive -project Studio.xcodeproj -scheme Studio -destination "$to" -archivePath "$work/Studio.xcarchive" \
	-derivedDataPath "$work/derived" SIGNED=YES CODE_SIGN_STYLE=Automatic "DEVELOPMENT_TEAM=$APPLE_TEAM_ID" "CURRENT_PROJECT_VERSION=$BUILD" PUSH_ENVIRONMENT=production
signed -exportArchive -archivePath "$work/Studio.xcarchive" -exportOptionsPlist "$work/export.plist"
