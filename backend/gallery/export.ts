import fs from "node:fs";
import path from "node:path";
import type { PassThrough, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { ZipFile } from "yazl";

import {
  type AccountIdentity,
  ownedQuery,
  recordsForRequest,
} from "../account/account-ownership.ts";
import { mediaFile, mediaParams } from "../persistence/media-paths.ts";
import { eachGalleryItem, filterVisibleGallery } from "./store.ts";

type GalleryExport = {
  req?: { studioAccount?: AccountIdentity };
  ids?: ReadonlySet<string> | null;
};

function safeName(name: unknown, fallback: string) {
  return (
    path
      .basename(String(name || ""))
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .trim() || fallback
  );
}

function* archiveEntries(req: GalleryExport["req"], ids: GalleryExport["ids"]) {
  const query = ownedQuery(req?.studioAccount);
  if (!query) return;
  const names = new Set<string>();
  const items = eachGalleryItem({
    ...query,
    status: "done",
    ...(ids ? { named: [...ids] } : { unlisted: false }),
  });
  for (const item of items) {
    if (req && !recordsForRequest([item], req).length) continue;
    if (!filterVisibleGallery([item], { disliked: Boolean(ids) }).length) continue;
    if (ids && ![item.id, item.url].some((key) => ids.has(String(key)))) continue;
    if (item.status !== "done") continue;
    const upscaleUrl = item.upscaleActive && item.upscale?.url;
    const media = mediaParams(upscaleUrl || item.url);
    const file = media && mediaFile(media.filename, media.subfolder);
    if (!file) continue;

    const original = safeName(item.outputName || item.filename, `${item.id || "output"}.png`);
    const originalExt = path.extname(original);
    const stem = path.basename(original, originalExt);
    const ext = upscaleUrl ? path.extname(file) : originalExt;
    let name = `gallery/${stem}${ext}`;
    let suffix = 2;
    while (names.has(name.toLowerCase())) {
      name = `gallery/${stem}-${suffix}${ext}`;
      suffix += 1;
    }
    names.add(name.toLowerCase());
    yield { name, file, createdAt: item.createdAt };
  }
}

/** The attachment name of a download, such as `studio-gallery-2026-10-20.zip`. */
export const exportFilename = (kind: string, extension: string, date = new Date()) =>
  `studio-${kind}-${date.toISOString().slice(0, 10)}.${extension}`;

export async function sendGalleryExport(res: Writable, { req, ids }: GalleryExport) {
  const zip = new ZipFile();
  const output = zip.outputStream as PassThrough;
  let reading: fs.ReadStream | undefined;
  const fail = (error: Error) => output.destroy(error);
  zip.on("error", fail);
  try {
    for (const { name, file, createdAt } of archiveEntries(req, ids)) {
      zip.addReadStreamLazy(
        name,
        { compress: false, mtime: new Date(createdAt || Date.now()) },
        (open) => {
          reading = fs.createReadStream(file);
          reading.once("error", fail);
          open(null, reading);
        },
      );
    }
    zip.end();
    await pipeline(output, res);
  } catch {
    res.destroy();
  } finally {
    reading?.destroy();
  }
}
