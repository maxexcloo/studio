#!/bin/sh
# Runs Studio with the fake Radiance on http://127.0.0.1:8799 for trying the app, never a real model.
# Usage: apple/Scripts/fixture.sh [pictures to make first, 60 by default]
# STUDIO_FIXTURE and STUDIO_FIXTURE_PORT give a second one its own folder and port; UI tests find it by TEST_RUNNER_SERVER.
set -eu
cd "$(dirname "$0")/../.."
count=${1:-60}
dir=${STUDIO_FIXTURE:-/tmp/studio-app}
port=${STUDIO_FIXTURE_PORT:-8799}
origin=http://127.0.0.1:$port
mkdir -p "$dir"
go build -o "$dir/studio" ./cmd/studio
go build -o "$dir/fake-radiance" ./cmd/fake-radiance
"$dir/fake-radiance" --listen "127.0.0.1:$((port + 1))" --samples frontend/e2e/samples &
radiance=$!
RADIANCE_API_KEY=fixture-key STUDIO_POLL_INTERVAL=20ms "$dir/studio" --config /dev/stdin <<YAML &
server: { host: "127.0.0.1", port: $port, public-url: "$origin" }
data-dir: $dir/data
auth: { mode: single-user }
radiance: { url: "http://127.0.0.1:$((port + 1))", api-key-env: RADIANCE_API_KEY }
plugins: { storyboard: { enabled: true } }
YAML
studio=$!
trap 'kill $studio $radiance 2>/dev/null' EXIT INT TERM
until curl -sf "$origin/api/ping" >/dev/null; do sleep 0.2; done
if [ ! -e "$dir/data/seeded" ]; then
	make() { curl -sf -o /dev/null -H 'Content-Type: application/json' -d "$1" "$origin/api/jobs"; }
	i=0
	while [ $i -lt "$count" ]; do
		for prompt in 'A container port across flat water' 'A glass cup of black tea' 'Dry desert hills' \
			'A striped beacon on a breakwater' 'Rowboats moored side by side' 'A snowfield range' \
			'Red gum blossom, macro' 'A mug of coffee on timber' 'A mountain ridge above a lake' \
			'A bowl of dark grapes' 'Sand dunes in low light' 'A blue boathouse' 'A boardwalk to the sea' \
			'A snowy peak in alpenglow' 'A white lighthouse at dusk'; do
			[ $i -lt "$count" ] || break
			i=$((i + 1))
			size=1024x768
			case $prompt in *boathouse*) size=768x1024 ;; esac
			make "{\"kind\":\"image\",\"model\":\"fixture-image\",\"request\":{\"prompt\":\"$prompt\",\"size\":\"$size\"}}"
		done
	done
	for i in 1 2 3; do
		make '{"kind":"video","model":"fixture-video","request":{"prompt":"Lenticular clouds over a range, time lapse"}}'
	done
	make '{"kind":"audio","model":"fixture-music","request":{"prompt":"A shanty, we sail till dawn","instructions":"Folk"}}'
	touch "$dir/data/seeded"
fi
echo "Studio is at $origin"
wait $studio
