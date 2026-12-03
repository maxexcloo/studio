import type { Application, Request, Response } from "express";

import { ownerIdForRequest } from "./account-ownership.ts";
import { type RouteAccount, directRoute } from "./domain/direct-route.ts";
import { clientOf } from "./http/access.ts";
import { localRefusal } from "./http/route-access.ts";
import { accountForRequest, multiUserEnabled } from "./multi-user-auth.js";
import { subjectMask } from "./providers/subject-mask.ts";
import {
  bytesForReferenceAccount,
  readMultipartUpload,
  referenceAssetForAccount,
  referenceAssetMetadataForAccount,
  saveUpload,
} from "./references.ts";
import type { uploadedGalleryItem } from "./uploads.ts";

type ReferenceRequest = Request<{ id: string }> & { studioAccount?: RouteAccount };

/** `uploaded(item)` hears of each new upload's gallery item, for image search. */
export function registerReferenceRoutes(
  app: Pick<Application, "get" | "post">,
  {
    uploaded = () => {},
  }: { uploaded?: (item: ReturnType<typeof uploadedGalleryItem>) => void } = {},
) {
  // The form's file becomes the `upload` the shared route takes; MCP passes its own.
  app.post("/api/reference-assets/upload", async (req, _res, next) => {
    req.body = { upload: await readMultipartUpload(req) };
    next();
  });
  directRoute(app, "POST", "/api/reference-assets/upload", async (account, { body }) => {
    const refusal = !account && localRefusal(account);
    if (refusal) return refusal;
    try {
      const { item, asset } = await saveUpload(body.upload, account?.userId || "");
      uploaded(item);
      return { status: 201, payload: { ok: true, asset } };
    } catch (error) {
      return { status: 400, payload: { error: (error as Error).message } };
    }
  });

  // The installed app's share target (manifest.webmanifest): an image or video shared to Studio is
  // saved as an upload and opens the composer with it (a video's first frame) as a reference. Another site's form post carries no session, and in
  // single-user mode the browser's own Sec-Fetch-Site marks it, so neither can add one.
  app.post("/share", async (req: ReferenceRequest, res) => {
    const site = String(req.headers["sec-fetch-site"] || "").toLowerCase();
    const account = multiUserEnabled ? accountForRequest(req) : null;
    const allowed =
      site !== "cross-site" &&
      site !== "same-site" &&
      (multiUserEnabled ? Boolean(account) : clientOf(req).thisComputer);
    if (!allowed) return res.redirect(303, "/images");
    req.studioAccount = account;
    try {
      const { item, asset } = await saveUpload(
        await readMultipartUpload(req),
        ownerIdForRequest(req),
      );
      uploaded(item);
      res.redirect(303, `/images?compose=1&shared=${encodeURIComponent(asset.id)}`);
    } catch {
      res.redirect(303, "/images?compose=1&shareFailed=1");
    }
  });

  // A video's frame (milliseconds in, or "last") kept as an image of its own, listed under Uploads.
  directRoute(app, "POST", "/api/gallery/frame", async (account, { body }) => {
    const refusal = !account && localRefusal(account);
    if (refusal) return refusal;
    const frame = body?.frame;
    try {
      const reference = referenceAssetForAccount(account, String(body?.galleryItemId || ""), {
        frame: Number.isInteger(frame) && frame >= 0 ? frame : "last",
      });
      const { item, asset } = await saveUpload(
        await bytesForReferenceAccount(account, reference.id),
        account?.userId || "",
      );
      uploaded(item);
      return { status: 201, payload: { ok: true, asset, itemId: item.id } };
    } catch (error) {
      return { status: 404, payload: { error: (error as Error).message } };
    }
  });

  directRoute(app, "POST", "/api/reference-assets/from-gallery", (account, { body }) => {
    const refusal = !account && localRefusal(account);
    if (refusal) return refusal;
    try {
      const asset = referenceAssetForAccount(account, String(body?.galleryItemId || ""), {
        // A video's last frame, or the one at a time in milliseconds.
        frame:
          body?.frame === "last" || (Number.isInteger(body?.frame) && body.frame >= 0)
            ? body.frame
            : "",
        // The whole video, for a video or audio slot.
        clip: body?.clip === true,
      });
      return { status: 200, payload: { ok: true, asset } };
    } catch (error) {
      return { status: 404, payload: { error: (error as Error).message } };
    }
  });

  const gone = (res: Response) => res.status(404).json({ error: "That reference image is gone." });

  app.get("/api/reference-assets/:id", (req: ReferenceRequest, res) => {
    try {
      res.json({ asset: referenceAssetMetadataForAccount(req.studioAccount, req.params.id) });
    } catch {
      gone(res);
    }
  });

  // The bytes a run would get for the reference, for the prompt assistant and MCP tools.
  directRoute(app, "GET", "/api/reference-assets/:id/media", async (account, { params }) => {
    try {
      referenceAssetMetadataForAccount(account, params.id);
      const { buffer, mime } = await bytesForReferenceAccount(account, params.id);
      return {
        status: 200,
        content: buffer,
        mime,
        headers: { "Cache-Control": "private, max-age=3600" },
      };
    } catch {
      return { status: 404, payload: { error: "That reference image is gone." } };
    }
  });

  directRoute(
    app,
    "POST",
    "/api/reference-assets/:id/subject-mask",
    async (account, { params, stop }) => {
      const refusal = !account && localRefusal(account);
      if (refusal) return refusal;
      let buffer;
      try {
        ({ buffer } = await bytesForReferenceAccount(account, params.id));
      } catch {
        return { status: 404, payload: { error: "That reference image is gone." } };
      }
      try {
        const content = await subjectMask(buffer, stop);
        return {
          status: 200,
          content,
          mime: "image/png",
          headers: { "Cache-Control": "no-store" },
        };
      } catch {
        return {
          status: 503,
          payload: {
            error: "Studio couldn't select the subject. Try again or paint the mask.",
          },
        };
      }
    },
    { stopOnDisconnect: true },
  );

  // Saved reference details carry this address; it leads to the reference's gallery thumbnail.
  app.get("/api/reference-assets/:id/thumbnail", (req: ReferenceRequest, res) => {
    try {
      res.redirect(
        302,
        referenceAssetMetadataForAccount(req.studioAccount, req.params.id).thumbnailUrl,
      );
    } catch {
      gone(res);
    }
  });
}
