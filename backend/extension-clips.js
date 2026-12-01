import fs from "node:fs";
import path from "node:path";

import { mediaFile, mediaParams, mediaPath, mediaUrls, videoPattern } from "./media-paths.js";
import { databaseFile, runtimeDatabase } from "./persistence/runtime.ts";

/**
 * The migrate-runtime step that deletes the Extend clips left behind by joined videos deleted
 * before deleting one took its clip too (gallery/store.js deleteGalleryFiles): a run's
 * `<name>-joined.mp4` output no gallery item shows any more, and its clip `<name>.<video>` beside
 * it that none shows either. The plan lists each clip's media path and size. Safe while Studio
 * runs: it only reads the queue and gallery, and the server holds neither file. Plans by default;
 * `apply` deletes. A second run finds nothing.
 */
export function extensionClips(dataDir, { apply = false } = {}) {
  if (!fs.existsSync(databaseFile(dataDir))) return { applied: apply, clips: [] };
  const db = runtimeDatabase(dataDir);
  const shown = new Set(
    db
      .prepare("SELECT key FROM studio_gallery")
      .all()
      .map(({ key }) => key),
  );
  const queue = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'studio_queue'")
    .get();
  const clips = new Map();
  for (const { record } of queue ? db.prepare("SELECT record FROM studio_queue").all() : []) {
    for (const { url } of JSON.parse(record).outputs ?? []) {
      const media = mediaParams(url);
      const base = /^(.+)-joined\.mp4$/.exec(media?.filename || "")?.[1];
      if (!base || shown.has(url)) continue;
      const folder = path.dirname(mediaPath(media.filename, media.subfolder) || "");
      if (!fs.existsSync(folder)) continue;
      for (const name of fs.readdirSync(folder)) {
        if (path.parse(name).name !== base || !videoPattern.test(name)) continue;
        const file = mediaFile(name, media.subfolder);
        if (file && !shown.has(mediaUrls(name, media.subfolder).url))
          clips.set(file, {
            file: path.join(media.subfolder, name),
            bytes: fs.statSync(file).size,
          });
      }
    }
  }
  const plan = [...clips.values()];
  if (apply) for (const file of clips.keys()) fs.rmSync(file, { force: true });
  return { applied: apply, clips: plan };
}
