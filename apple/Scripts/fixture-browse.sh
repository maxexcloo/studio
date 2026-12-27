#!/bin/sh
# Runs Studio with the fake Radiance and stand-ins for Civitai and Reddit, for trying Browse and its UI tests: neither
# site is ever asked. Needs ffmpeg and node. STUDIO_FIXTURE and STUDIO_FIXTURE_PORT are as in fixture.sh; the stand-ins
# take the two ports ten above. Simulators show Civitai's pictures once they trust the stand-in:
#   xcrun simctl keychain <device> add-root-cert <folder>/cert.pem
set -eu
cd "$(dirname "$0")/../.."
export STUDIO_FIXTURE="${STUDIO_FIXTURE:-/tmp/browse-fixture}"
dir=$STUDIO_FIXTURE
port=${STUDIO_FIXTURE_PORT:-8861}
origin=http://127.0.0.1:$port
sites=$((port + 10))
samples=frontend/e2e/samples
mkdir -p "$dir/pics" "$dir/hls" "$dir/models" "$dir/loras"
make() { ffmpeg -v error -y "$@" </dev/null; }
if [ ! -e "$dir/cert.pem" ]; then
	for size in 832x1216 1216x832 1024x1024 768x1344 1344x768 896x1152; do
		crop="scale=$(echo $size | tr x :):force_original_aspect_ratio=increase,crop=$(echo $size | tr x :)"
		for picture in "$samples"/*.jpg; do
			name=$(basename "$picture" .jpg)
			[ "$name" = clouds.poster ] || make -i "$picture" -vf "$crop" -q:v 4 "$dir/pics/$name-$size.jpg"
		done
	done
	for size in 720x1280 1280x720 720x720; do
		crop="scale=$(echo $size | tr x :):force_original_aspect_ratio=increase,crop=$(echo $size | tr x :)"
		for name in clouds dunes ridge; do
			case $name in
			clouds) set -- -stream_loop 2 -i "$samples/clouds.mp4" ;;
			*) set -- -loop 1 -t 6 -i "$samples/$name.jpg" ;;
			esac
			make "$@" -f lavfi -i sine=frequency=220:duration=8 -shortest -vf "$crop" -r 24 -c:v libx264 -pix_fmt yuv420p -crf 30 \
				-movflags +faststart -c:a aac "$dir/pics/$name-$size.mp4"
			make -i "$dir/pics/$name-$size.mp4" -frames:v 1 "$dir/pics/$name-$size.mp4.jpg"
		done
	done
	make -i "$dir/pics/clouds-1280x720.mp4" -c copy -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_type fmp4 -hls_flags single_file \
		-hls_segment_filename "$dir/hls/HLS_720.mp4" "$dir/hls/HLS_720.m3u8"
	printf '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720\nHLS_720.m3u8\n' >"$dir/hls/HLSPlaylist.m3u8"
	for name in tea mug; do make -i "$dir/pics/$name-832x1216.jpg" "$dir/pics/$name.png"; done
	openssl req -x509 -newkey rsa:2048 -nodes -keyout "$dir/key.pem" -out "$dir/cert.pem" -days 300 -subj /CN=localhost \
		-addext 'subjectAltName=DNS:localhost' -addext 'basicConstraints=critical,CA:TRUE' 2>/dev/null
fi
go build -o "$dir/studio" ./cmd/studio
go build -o "$dir/fake-radiance" ./cmd/fake-radiance
node apple/Scripts/fixture-browse.mjs "$sites" &
pids=$!
"$dir/fake-radiance" --listen "127.0.0.1:$((port + 1))" --samples "$samples" &
pids="$pids $!"
trap 'kill $pids 2>/dev/null' EXIT INT TERM
RADIANCE_API_KEY=fixture-key PROVIDER_TOKEN=fixture-token AGENT_KEY=fixture-agent STUDIO_POLL_INTERVAL=20ms "$dir/studio" --config /dev/stdin <<YAML &
server: { host: "127.0.0.1", port: $port, public-url: "$origin" }
data-dir: $dir/data
auth: { mode: single-user }
radiance: { url: "http://127.0.0.1:$((port + 1))", api-key-env: RADIANCE_API_KEY }
agent: { model-dir: $dir/models, lora-dir: $dir/loras }
plugins:
  chat: { enabled: true }
  civitai: { enabled: true, url: "http://127.0.0.1:$sites/civitai/api/v1", api-key-env: PROVIDER_TOKEN }
  compare: { enabled: true }
  dream: { enabled: true, daily-limit-images: 4, models: [fixture-image] }
  reddit: { enabled: true, redlib-url: "http://127.0.0.1:$sites", redlib-link-url: "https://redlib.example" }
  taste: { enabled: true }
YAML
pids="$pids $!"
until curl -sf "$origin/api/ping" >/dev/null; do sleep 0.2; done
echo "Studio is at $origin"
wait
