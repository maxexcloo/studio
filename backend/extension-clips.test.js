import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "./fixtures/temporary.js";

const mediaDir = temporaryFolder("studio-extension-clips-media-");
process.env.STUDIO_MEDIA_DIR = mediaDir;
const { extensionClips } = await import("./extension-clips.js");
const { mediaUrls } = await import("./media-paths.js");
const { closeRuntimeDatabase, runtimeDatabase } = await import("./persistence/runtime.ts");

test("extensionClips deletes only the clips of joined videos no gallery item shows", (t) => {
  const dataDir = temporaryFolder("studio-extension-clips-");
  t.after(() => closeRuntimeDatabase(dataDir));
  const db = runtimeDatabase(dataDir);
  db.exec("CREATE TABLE studio_queue (id TEXT PRIMARY KEY, record TEXT NOT NULL)");
  const job = (id, name) =>
    db
      .prepare("INSERT INTO studio_queue (id, record) VALUES (?, ?)")
      .run(id, JSON.stringify({ outputs: [{ url: mediaUrls(name, "").url }] }));
  for (const name of ["deleted.mp4", "kept.mp4", "kept-joined.mp4"])
    fs.writeFileSync(path.join(mediaDir, name), "video");
  job("deleted", "deleted-joined.mp4");
  job("kept", "kept-joined.mp4");
  const url = mediaUrls("kept-joined.mp4", "").url;
  db.prepare("INSERT INTO studio_gallery (key, value) VALUES (?, ?)").run(
    url,
    JSON.stringify({ id: url, url }),
  );
  const planned = { applied: false, clips: [{ file: "deleted.mp4", bytes: 5 }] };
  assert.deepEqual(extensionClips(dataDir), planned);
  assert.deepEqual(extensionClips(dataDir, { apply: true }), { ...planned, applied: true });
  assert.deepEqual(fs.readdirSync(mediaDir).sort(), ["kept-joined.mp4", "kept.mp4"]);
  assert.deepEqual(extensionClips(dataDir), { applied: false, clips: [] });
});
