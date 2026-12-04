import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { recordBelongsToAccount } from "../account/account-ownership.ts";
import { directRoute } from "../domain/direct-route.ts";
import type { Store } from "../domain/store.ts";
import { mediaFile, mediaParams, mediaPath, mediaUrls } from "../persistence/media-paths.ts";
import { addGalleryItems, galleryItem } from "./store.ts";
import { editClip, probeVideo, videoEditKinds } from "./video-previews.ts";

/**
 * The Edit menu's video edits (Reverse, …): ffmpeg writes the edited clip beside the original, which
 * stays, and it is saved as a new version of it, owned by the same account. The version is a
 * finished job made from the original (`store.recordFinished`), in the original's session.
 */
export function registerVideoEditRoutes(
  app: object,
  { store }: { store: Pick<Store, "job" | "createSession" | "recordFinished"> },
) {
  directRoute(app, "POST", "/api/gallery/video-edit", async (account, { body }) => {
    const { galleryItemId, kind } = body || {};
    if (!videoEditKinds.includes(kind))
      return { status: 400, payload: { error: "Unknown video edit." } };
    const item = galleryItem(galleryItemId);
    const media =
      item?.type === "video" &&
      item.status === "done" &&
      recordBelongsToAccount(item, account) &&
      mediaParams(item.url);
    const source = media && mediaFile(media.filename, media.subfolder);
    if (!source || !media)
      return {
        status: 404,
        payload: { error: "That video is no longer in the gallery." },
      };
    const name = `${path.parse(media.filename).name}-${kind}-${crypto.randomUUID().slice(0, 8)}.mp4`;
    const output = mediaPath(name, media.subfolder);
    if (!output) return { status: 500, payload: { error: "Couldn't save the edited video." } };
    try {
      await editClip(source, output, kind);
    } catch (error) {
      await fs.promises.rm(output, { force: true });
      return {
        status: 500,
        payload: { error: error instanceof Error ? error.message : String(error) },
      };
    }
    const ownerId = item.ownerId || "";
    const parent = item.jobId ? store.job(ownerId, item.jobId) : undefined;
    const session = parent ? parent.sessionId : store.createSession(ownerId, "Edit Video").id;
    const urls = mediaUrls(name, media.subfolder);
    const job = store.recordFinished(
      ownerId,
      session,
      { ...(parent?.input || item.settings), prompt: item.prompt || "", kind: "video" },
      {
        parentJobId: parent?.id,
        parentItemId: item.id,
        outputs: [{ id: urls.url, url: urls.url, type: "video" }],
      },
    );
    const size = await probeVideo(output);
    // The original's prompt, settings and title carry over; its rating, upscale, caption, generation
    // time and source do not: the edit is a version of the original.
    const {
      caption: _caption,
      derived: _derived,
      durationMs: _durationMs,
      rating: _rating,
      parentJobId: _parentJobId,
      playbackDurationMs: _playbackDurationMs,
      timing: _timing,
      upscale: _upscale,
      upscaleActive: _upscaleActive,
      ...kept
    } = item;
    const version = {
      ...kept,
      ...urls,
      id: urls.url,
      jobId: job.id,
      parentItemId: item.id,
      ...(parent ? { parentJobId: parent.id } : {}),
      outputName: name,
      index: 0,
      width: size?.width || item.width,
      height: size?.height || item.height,
      ...(size?.durationMs ? { playbackDurationMs: size.durationMs } : {}),
      createdAt: new Date().toISOString(),
    };
    addGalleryItems([version]);
    return { status: 201, payload: { ok: true, id: version.id, jobId: job.id } };
  });
}
