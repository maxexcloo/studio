import type { Express } from "express";

import { directRoute } from "../domain/direct-route.ts";
import { isObject } from "../domain/values.ts";
import { localRefusal } from "../http/route-access.ts";
import { readMultipartUpload, saveUpload } from "../reference/references.ts";
import { logWarning } from "../runtime/crash-log.ts";
import { promptTitle } from "./records.ts";

const text = (value: unknown, max: number) =>
  typeof value === "string"
    ? value
        .replace(/[\x00-\x08\x0b-\x1f\x7f]+/g, " ")
        .trim()
        .slice(0, max)
    : "";

/**
 * What an imported picture records of where it was made: its prompt, model, creation time and
 * source link with title. Anything missing or unreadable is left out; a time must be a real past
 * time.
 */
export function importRecord(value: unknown) {
  const record = isObject(value) ? value : {};
  const source = isObject(record.source) ? record.source : {};
  const time = Date.parse(typeof record.createdAt === "string" ? record.createdAt : "");
  let url = "";
  try {
    const link = new URL(String(source.url || ""));
    if (["http:", "https:"].includes(link.protocol)) url = link.href;
  } catch {}
  const title = text(source.title, 160);
  return {
    prompt: text(record.prompt, 20000),
    model: text(record.model, 80),
    createdAt: Number.isFinite(time) && time <= Date.now() ? new Date(time).toISOString() : "",
    source: url ? { url, ...(title ? { title } : {}) } : undefined,
  };
}

/**
 * Saves a picture made elsewhere (another app's history) as `ownerId`'s upload with its record
 * (`importRecord`). An upload of the same bytes is kept as it is, so an import can run again.
 */
export async function importUpload(
  upload: Parameters<typeof saveUpload>[0],
  record: unknown,
  ownerId = "",
) {
  const kept = importRecord(record);
  return saveUpload(
    { ...upload, ...kept, name: kept.prompt ? promptTitle(kept.prompt) : upload.name },
    ownerId,
  );
}

/**
 * POST /api/gallery/import: a form's `image` file and its `record` field (JSON, `importRecord`),
 * saved into the caller's own uploads. `uploaded(item)` hears of each new one, for image search.
 */
export function registerGalleryImportRoute(
  app: Express,
  {
    uploaded = () => {},
  }: { uploaded?: (item: Awaited<ReturnType<typeof saveUpload>>["item"]) => void } = {},
) {
  app.post("/api/gallery/import", async (req, _res, next) => {
    const upload = await readMultipartUpload(req);
    req.body = { upload, record: JSON.parse(upload.fields.record || "{}") };
    next();
  });
  directRoute(app, "POST", "/api/gallery/import", async (account, { body }) => {
    const refused = account ? null : localRefusal(account);
    if (refused) return refused;
    try {
      const { item, added } = await importUpload(body.upload, body.record, account?.userId || "");
      if (added) uploaded(item);
      return { status: added ? 201 : 200, payload: { ok: true, id: item.id, added } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logWarning("Gallery import failed", { account: account?.userId, reason: message });
      return { status: 400, payload: { error: message } };
    }
  });
}
