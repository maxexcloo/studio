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
command -v ffmpeg >/dev/null || { echo "Studio needs ffmpeg to keep what it makes" >&2; exit 1; }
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
	send() { curl -sf -X "$1" -H 'Content-Type: application/json' -d "$3" "$origin/api/$2"; }
	make() { send POST jobs "$1" >/dev/null; }
	# What the UI tests open by name, first so the gallery still starts with the pictures below.
	send PUT library/items/loras/fixture-adapter \
		'{"name":"Analogue Film","data":{"strength":0.6,"strengthRange":[0.4,1.2]},"review":true}' >/dev/null
	send PATCH preferences '{"loraStacks":[{"name":"Painted","loras":[{"name":"fixture-adapter","strength":0.6}]}]}' >/dev/null
	for name in Mara Otis June; do
		send POST characters "{\"name\":\"$name\",\"appearance\":\"a tall person with grey eyes\"}" >/dev/null
	done
	for name in Coast Mountains; do send POST gallery/collections "{\"name\":\"$name\"}" >/dev/null; done
	chat=$(send POST plugins/chat/conversations '{"title":"Harbour Notes","model":"fixture-chat"}' | sed 's/.*"id":"\([^"]*\)".*/\1/')
	send POST "plugins/chat/conversations/$chat/messages" '{"content":"fixture:reply Boats at anchor."}' >/dev/null
	send POST "plugins/shares/chats/$chat" '{}' >/dev/null
	for step in 'boathouse:A blue boathouse' 'lighthouse:A white lighthouse at dusk' 'snow:A snowfield range' 'snow:A snowfield range at dawn'; do
		make "{\"kind\":\"image\",\"model\":\"fixture-image\",\"trail\":\"trail:${step%%:*}\",\"request\":{\"prompt\":\"${step#*:}\",\"size\":\"1024x768\"}}"
	done
	send POST plugins/compare/comparisons '{"title":"Blue Boathouse","prompt":"A blue boathouse",
		"matrix":{"prompts":["A blue boathouse","A white lighthouse at dusk"],"models":["fixture-image","fixture-pool"],
		"base":{"kind":"image","model":"fixture-image","settings":{"count":1}}}}' >/dev/null
	send POST plugins/compare/comparisons '{"prompt":"Waves on a breakwater","variants":[
		{"kind":"video","model":"fixture-video","label":"Seed 1","settings":{"seed":1}},
		{"kind":"video","model":"fixture-video","label":"Seed 2","settings":{"seed":2}}]}' >/dev/null
	send POST plugins/storyboard/storyboards '{"title":"Harbour Morning","brief":"A harbour wakes up."}' >/dev/null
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
	# Ready once everything is made.
	until curl -sf "$origin/api/jobs?status=queued,running,cancelling" | grep -q '"items":\[\]'; do sleep 0.5; done
	if ! curl -sf "$origin/api/jobs?status=failed" | grep -q '"items":\[\]'; then
		echo "The fake Radiance's pictures couldn't be kept: does ffmpeg have libwebp?" >&2
		exit 1
	fi
fi
echo "Studio is at $origin"
wait $studio
