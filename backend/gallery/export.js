import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { ZipFile } from "yazl";

import { ownedQuery, recordsForRequest } from "../account-ownership.js";
import { isMediaUrl, mediaRoot } from "../media-paths.js";
import { isInside } from "../paths.js";
import { eachGalleryItem, filterVisibleGallery, outputFileCandidates } from "./store.js";

function safeName(name, fallback) {
  return (
    path
      .basename(String(name || ""))
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .trim() || fallback
  );
}

function archiveEntries(req = null, ids = null) {
  const entries = [];
  const names = new Set();
  const add = (folder, item, source) => {
    const original = safeName(item.outputName || item.filename, `${item.id || "output"}.png`);
    let name = `${folder}/${original}`;
    let suffix = 2;
    while (names.has(name.toLowerCase())) {
      const ext = path.extname(original);
      name = `${folder}/${path.basename(original, ext)}-${suffix}${ext}`;
      suffix += 1;
    }
    names.add(name.toLowerCase());
    entries.push({ name, ...source, createdAt: item.createdAt });
  };
  const query = ownedQuery(req?.studioAccount);
  const items = query
    ? eachGalleryItem({
        ...query,
        status: "done",
        unlisted: false,
        ...(ids && { named: [...ids] }),
      })
    : [];
  for (const item of items) {
    if (req && !recordsForRequest([item], req).length) continue;
    if (!filterVisibleGallery([item]).length) continue;
    if (ids && ![item.id, item.url].some((key) => ids.has(String(key)))) continue;
    // Only Studio media is on this computer.
    if (item.status !== "done" || !isMediaUrl(item.url)) continue;
    const file = outputFileCandidates(item)
      .map((candidate) => path.resolve(candidate))
      .find((resolved) => {
        if (!isInside(mediaRoot, resolved, { orSame: true })) return false;
        try {
          return fs.statSync(resolved).isFile();
        } catch {
          return false;
        }
      });
    if (file) add("gallery", item, { file });
  }
  return entries;
}

/** The attachment name of a download, such as `studio-gallery-2026-10-20.zip`. */
export const exportFilename = (kind, extension, date = new Date()) =>
  `studio-${kind}-${date.toISOString().slice(0, 10)}.${extension}`;

export async function sendGalleryExport(res, { req = null, ids = null } = {}) {
  const zip = new ZipFile();
  let reading;
  const fail = (error) => zip.outputStream.destroy(error);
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
    await pipeline(zip.outputStream, res);
  } catch {
    res.destroy();
  } finally {
    reading?.destroy();
  }
}
