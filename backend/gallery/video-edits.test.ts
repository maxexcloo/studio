import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { findDirectRoute } from "../domain/direct-route.ts";
import { openDatabase } from "../persistence/runtime.ts";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-video-edits-"));
process.env.STUDIO_DATA_DIR = temporary;
process.env.STUDIO_MULTI_USER = "1";
const [{ registerVideoEditRoutes }, { Store }, media, previews] = await Promise.all([
  import("./video-edits.ts"),
  import("../domain/store.ts"),
  import("../persistence/media-paths.ts"),
  import("../video-previews.ts"),
]);
const { setGallery, gallery: galleryRows } = await import("../fixtures/gallery.ts");
after(() => fs.rmSync(temporary, { recursive: true, force: true }));
const encoder = "ffmpeg";
let available = true;
try {
  execFileSync(encoder, ["-version"], { stdio: "ignore" });
} catch {
  available = false;
}

const store = new Store(openDatabase(":memory:"));
const app = {};
registerVideoEditRoutes(app, { store });
const edit = findDirectRoute(app, "POST", "/api/gallery/video-edit")!;
const account = (userId: string) => ({
  userId,
  authenticated: true,
  role: "user",
  features: { gallery: true },
});
async function call(userId: string, body: { galleryItemId: string; kind: string }) {
  const answer = await edit.run(account(userId), { params: {}, query: {}, body });
  assert.ok("payload" in answer);
  return { code: answer.status, body: answer.payload };
}

/** A two-second clip with sound in Alice's media folder, made by a job in her session. */
function seed() {
  const subfolder = media.mediaSubfolder("alice");
  const file = media.mediaPath("clip.mp4", subfolder)!;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync(encoder, [
    ...["-hide_banner", "-loglevel", "error", "-y"],
    ...["-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=2"],
    ...["-f", "lavfi", "-i", "sine=frequency=440:duration=2"],
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", file],
  ]);
  const session = store.createSession("alice", "Waves");
  const parent = store.enqueue("alice", session.id, { prompt: "A wave" }, "animate");
  const { url } = media.mediaUrls("clip.mp4", subfolder);
  setGallery([
    {
      id: url,
      url,
      jobId: parent.id,
      ownerId: "alice",
      type: "video",
      status: "done",
      prompt: "A wave",
      rating: "liked",
      createdAt: "2026-11-01T00:00:00.000Z",
    },
  ]);
  return { file, parent, url };
}

/** The clip one of Alice's edits saved. */
async function edited(url: string, edit: { kind: string }) {
  const res = await call("alice", { galleryItemId: url, ...edit });
  assert.equal(res.code, 201, JSON.stringify(res.body));
  const id = res.body.id as string;
  const { filename, subfolder } = media.mediaParams(id)!;
  const clip = await previews.probeVideo(media.mediaFile(filename, subfolder)!);
  assert.ok(clip);
  return { id, clip };
}
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 150, `got ${actual} ms, not ${expected}`);

test(
  "Each video edit saves the edited clip as a version of the original",
  {
    skip: !available,
  },
  async () => {
    const { file, parent, url } = seed();
    const denied = await call("bob", { galleryItemId: url, kind: "reverse" });
    assert.equal(denied.code, 404);
    const reversed = await edited(url, { kind: "reverse" });
    const version = galleryRows().find((item) => item.id === reversed.id);
    assert.ok(version?.jobId);
    assert.deepEqual(
      [version.ownerId, version.prompt, version.rating],
      ["alice", "A wave", undefined],
    );
    const { parentJobId, parentItemId } = store.job("alice", version.jobId)!;
    assert.deepEqual([parentJobId, parentItemId], [parent.id, url]);
    near(reversed.clip.durationMs, 2000);
    assert.equal(reversed.clip.audio, true);
    // The original stays.
    assert.ok(fs.existsSync(file));
    // Back and Forth repeats no frame at the turn and is silent, like its download.
    const loop = (await edited(url, { kind: "loop" })).clip;
    near(loop.durationMs, 3958);
    assert.equal(loop.audio, false);
    // Slow Motion takes twice as long at the same rate; Smooth Motion doubles the rate.
    const slow = (await edited(url, { kind: "slow" })).clip;
    near(slow.durationMs, 4000);
    assert.deepEqual([slow.fps, slow.audio], [24, true]);
    assert.equal((await edited(url, { kind: "smooth" })).clip.fps, 48);
  },
);
