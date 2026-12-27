// Starts the fake Radiance, the stand-in providers and Studio in single-user mode on a temporary
// data folder, seeds it and hands its address to the tests; the returned function tears it down.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";

import { request } from "@playwright/test";

import { seed, solidPng } from "./fixtures";
import { startRedlib } from "./redlib";
import { startUpstream } from "./upstream";

export async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as { port: number };
  probe.close();
  return port;
}

/** The fake Radiance prints its address once it listens. */
async function startRadiance(binary: string) {
  const samples = process.env.TOUR_SAMPLES;
  const child = spawn(
    binary,
    ["--listen", "127.0.0.1:0", ...(samples ? ["--samples", samples] : [])],
    {
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const [url] = (await once(createInterface({ input: child.stdout! }), "line")) as [string];
  return { child, url };
}

export async function started(origin: string, studio: ChildProcess) {
  for (let attempt = 0; attempt < 100 && studio.exitCode === null; attempt++) {
    const ok = await fetch(`${origin}/api/ping`).then(
      (response) => response.ok,
      () => false,
    );
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Studio did not start");
}

export default async function globalSetup() {
  // `container.sh` builds both binaries for this checkout.
  const radiance = await startRadiance(process.env.FAKE_RADIANCE_BINARY!);
  const upstream = await startUpstream();
  const redlib = await startRedlib();
  const dir = await mkdtemp(join(tmpdir(), "studio-e2e-"));
  // Thumbnails come from ffmpeg; a stand-in that keeps each image as its own thumbnail keeps the
  // run independent of it. A piped output, as the ThumbHash frame, writes nothing rather than a file
  // named for the pipe. Browsers detect the image format, whatever the thumbnail's type. A video's
  // thumbnail is a picture of its own, as a clip is no poster.
  // The tour's is a frame of its sample clip.
  const samples = process.env.TOUR_SAMPLES;
  await writeFile(
    join(dir, "poster.png"),
    samples
      ? await readFile(join(samples, "clouds.poster.jpg"))
      : solidPng(640, 360, [52, 110, 122]),
  );
  await writeFile(
    join(dir, "ffmpeg"),
    `#!/bin/sh
for arg do [ "$previous" = -i ] && input=$arg; [ "$previous" = -f ] && format=$arg; previous=$arg; done
case "$arg" in -|pipe:1) exit ;; esac
[ "$format" = webp ] && [ "$(head -c 8 "$input" | tail -c 4)" = ftyp ] && input=${join(dir, "poster.png")}
cp "$input" "$arg"
`,
  );
  await chmod(join(dir, "ffmpeg"), 0o700);
  // ffprobe reads every video as the tour's sample clip when TOUR_SAMPLES is set, else the fake
  // Radiance's 32x18 clip (8 frames in a second).
  const probe = samples
    ? {
        streams: [{ codec_type: "video", width: 480, height: 270, r_frame_rate: "12/1" }],
        format: { duration: "3" },
      }
    : {
        streams: [{ codec_type: "video", width: 32, height: 18, r_frame_rate: "8/1" }],
        format: { duration: "1" },
      };
  // A sound is always the fake Radiance's second of tone.
  const sound = { streams: [{ codec_type: "audio" }], format: { duration: "1" } };
  await writeFile(
    join(dir, "ffprobe"),
    `#!/bin/sh
for file do :; done
[ "$(head -c 4 "$file")" = RIFF ] && exec printf '%s' '${JSON.stringify(sound)}'
printf '%s' '${JSON.stringify(probe)}'
`,
  );
  await chmod(join(dir, "ffprobe"), 0o700);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const config = `
server: { host: "127.0.0.1", port: ${port}, public-url: "${origin}" }
data-dir: ${join(dir, "data")}
auth: { mode: single-user }
radiance: { url: "${radiance.url}", api-key-env: RADIANCE_API_KEY }
models: { embedding: fixture-embed }
plugins:
  chat: { enabled: true }
  civitai: { enabled: true, url: "${upstream.origin}/civitai", api-key-env: PROVIDER_TOKEN }
  cloud: { enabled: true, url: "${upstream.origin}/cloud", api-key-env: PROVIDER_TOKEN }
  compare: { enabled: true }
  dream: { enabled: true, daily-limit-images: 4, models: [fixture-image] }
  reddit: { enabled: true, redlib-url: "${redlib.origin}", redlib-link-url: "${redlib.origin}" }
  storyboard: { enabled: true }
  taste: { enabled: true }
`;
  await writeFile(join(dir, "studio.yaml"), config);
  const studio = spawn(process.env.STUDIO_BINARY!, ["--config", join(dir, "studio.yaml")], {
    env: {
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      RADIANCE_API_KEY: "fixture-key",
      PROVIDER_TOKEN: "fixture-token",
      STUDIO_POLL_INTERVAL: "20ms",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const teardown = async () => {
    studio.kill("SIGTERM");
    radiance.child.kill("SIGTERM");
    upstream.close();
    redlib.close();
    await Promise.all(
      [studio, radiance.child].map((child) => child.exitCode ?? once(child, "exit")),
    );
    await rm(dir, { force: true, recursive: true });
  };
  try {
    await started(origin, studio);
    const api = await request.newContext({ baseURL: origin });
    process.env.STUDIO_FIXTURES = JSON.stringify(await seed(api));
    await api.dispose();
  } catch (error) {
    await teardown();
    throw error;
  }
  process.env.STUDIO_PATH = `${dir}${delimiter}${process.env.PATH}`;
  process.env.RADIANCE_URL = radiance.url;
  process.env.STUDIO_URL = origin;
  return teardown;
}
