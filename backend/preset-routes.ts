import fs from "node:fs";

import type { Application, Request, RequestHandler, Response } from "express";
import sharp from "sharp";

import type { MediaItem } from "../frontend/src/types.ts";
import { civitaiFetch, civitaiJson, limitedBody } from "./civitai/access.js";
import { importCivitaiImage, matchResources } from "./civitai/import.js";
import { downloadPresetImage, presetFromGallery, refreshImportedItem } from "./civitai/library.js";
import { importedImageFile } from "./gallery/files.ts";
import {
  deleteGalleryFiles,
  forgetGalleryItems,
  galleryItem,
  visibleGallery,
} from "./gallery/store.js";
import { requireLocal } from "./http/route-access.ts";
import { libraryDownloadAccess, startLibraryDownload } from "./library/downloads.ts";
import { type PresetResource, presetGrade } from "./library/grade.ts";
import type { createModelCatalogue } from "./model/catalogue.ts";
import { getFileThumbnail } from "./thumbnails.ts";
import { getFileVideoPoster, getFileVideoPreview, sendVideoPreview } from "./video-previews.ts";

type Preset<Resource = PresetResource> = Record<string, unknown> & {
  id: string;
  name?: string;
  savedAt?: string;
  previewUrl?: string;
  resources?: Resource[];
};
type MatchedResource = PresetResource & { status: string; name: string };
type MatchedPreset = Preset<MatchedResource> & {
  resources: MatchedResource[];
  downloadWarnings?: string[];
};
type PresetRequest = Request<{ id: string }>;
type PresetOptions = {
  models: ReturnType<typeof createModelCatalogue>["catalogueModels"];
  json?: typeof civitaiJson;
  imageRequest?: typeof civitaiFetch;
  download?: typeof startLibraryDownload;
};

function summary({ previewUrl: _, ...preset }: Preset) {
  return {
    ...preset,
    thumbnailUrl: `/api/presets/${preset.id}/thumbnail`,
    ...(Array.isArray(preset.resources) ? { grade: presetGrade(preset) } : {}),
  };
}

export function registerPresetRoutes(
  app: Application,
  {
    models,
    json = civitaiJson,
    imageRequest = civitaiFetch,
    download = startLibraryDownload,
  }: PresetOptions,
) {
  const route =
    (
      handler: (req: PresetRequest, res: Response) => Promise<void>,
      write = false,
    ): RequestHandler<{ id: string }> =>
    async (req, res) => {
      if (write && !requireLocal(req, res)) return;
      res.setHeader("Cache-Control", "no-store");
      await handler(req, res);
    };
  // The list matches by name and size only (never reading a model); opening one image verifies its checksums and updates its gallery copy.
  const matched = async (
    preset: Preset,
    catalogue?: Awaited<ReturnType<PresetOptions["models"]>>,
    { verify = true } = {},
  ) => {
    const resolved: MatchedPreset = await matchResources(preset, catalogue || (await models()), {
      verify,
    });
    resolved.downloadWarnings = (resolved.downloadWarnings || []).filter((warning) =>
      resolved.resources.some(
        (resource) => resource.status === "missing" && warning.startsWith(`${resource.name}:`),
      ),
    );
    if (verify) refreshImportedItem(resolved);
    return summary(resolved);
  };
  const images = (query: Parameters<typeof visibleGallery>[0]): Preset[] =>
    (visibleGallery(query) as (MediaItem & { civitai?: unknown })[])
      .filter((item) => item.civitai && importedImageFile(item))
      .map(presetFromGallery);
  const lookup = (id: string) =>
    /^[1-9]\d*$/.test(id)
      ? images({ ids: [`civitai:${id}`] }).find((item) => item.id === id)
      : null;

  app.get(
    "/api/presets",
    route(async (_req, res) => {
      const catalogue = await models();
      res.json({
        ok: true,
        presets: await Promise.all(
          images({ idPrefix: "civitai:" }).map((item) =>
            matched(item, catalogue, { verify: false }),
          ),
        ),
        downloads: libraryDownloadAccess(),
      });
    }),
  );
  app.post(
    "/api/presets",
    route(async (req, res) => {
      const id = String(req.body?.id || "");
      const preset = lookup(id);
      if (!preset) throw new Error("Import a preset before saving it.");
      const name = String(req.body?.name || preset.name)
        .trim()
        .slice(0, 120);
      if (!name) throw new Error("Give the preset a name.");
      const saved = await downloadPresetImage(
        { ...preset, name, savedAt: preset.savedAt || new Date().toISOString() },
        { models, imageRequest, download },
      );
      res.json({ ok: true, preset: await matched(saved) });
    }, true),
  );
  app.delete(
    "/api/presets/:id",
    route(async (req, res) => {
      const item = galleryItem(`civitai:${req.params.id}`);
      if (item) {
        deleteGalleryFiles([item]);
        forgetGalleryItems([item]);
      }
      res.json({ ok: true });
    }, true),
  );
  app.get(
    "/api/presets/:id/media",
    route(async (req, res) => {
      const item = galleryItem(`civitai:${req.params.id}`);
      const file = importedImageFile(item);
      if (!file || !fs.existsSync(file)) {
        res.sendStatus(404);
        return;
      }
      if (item.type === "video") {
        res.type("mp4").sendFile(file, { dotfiles: "allow" });
        return;
      }
      res.type("png").sendFile(file, { dotfiles: "allow" });
    }),
  );
  app.get(
    "/api/presets/:id/video-preview",
    route(async (req, res) => {
      const item = galleryItem(`civitai:${req.params.id}`);
      const file = importedImageFile(item);
      if (item?.type !== "video" || !file || !fs.existsSync(file)) {
        res.sendStatus(404);
        return;
      }
      if (req.query.poster === "1") {
        res.type("jpeg").sendFile(await getFileVideoPoster(file), { dotfiles: "allow" });
        return;
      }
      sendVideoPreview(req, res, await getFileVideoPreview(file));
    }),
  );
  app.get(
    "/api/presets/:id/thumbnail",
    route(async (req, res) => {
      if (!/^[1-9]\d*$/.test(req.params.id)) throw new Error("Unknown preview.");
      const item = galleryItem(`civitai:${req.params.id}`);
      const local = importedImageFile(item);
      if (local && fs.existsSync(local)) {
        // Made once per file version; the browser keeps it and only checks that it is unchanged.
        res.setHeader("Cache-Control", "private, no-cache");
        if (item.type === "video") {
          res.type("jpeg").sendFile(await getFileVideoPoster(local), { dotfiles: "allow" });
          return;
        }
        const thumbnail = await getFileThumbnail(local, "preset");
        if (!thumbnail) {
          res.sendStatus(404);
          return;
        }
        res.setHeader("ETag", thumbnail.etag);
        res.type("webp").sendFile(thumbnail.file, { dotfiles: "allow" });
        return;
      }
      const preset = lookup(req.params.id);
      if (!preset?.previewUrl) {
        res.sendStatus(404);
        return;
      }
      const response = await imageRequest(
        preset.previewUrl,
        { signal: AbortSignal.timeout(30000) },
        { media: true },
      );
      if (!response.ok) {
        await response.body?.cancel();
        res.sendStatus(404);
        return;
      }
      const buffer = await sharp(await limitedBody(response, 15 * 1024 * 1024), {
        limitInputPixels: 40000000,
      })
        .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      res.type("webp").send(buffer);
    }),
  );
  // The Library's Import page (library/routes.js): a saved image without its files queued, which
  // Download Missing does in one tap, and a saved image matched again.
  const importImage = async (url: string) => {
    const source = await importCivitaiImage(url, { json });
    const preset = await downloadPresetImage(
      { ...source, savedAt: new Date().toISOString() },
      { models, imageRequest, download: async () => null },
    );
    return matched(preset);
  };
  const resolvePreset = async (id: unknown, { verify = false } = {}) => {
    const preset = lookup(String(id || ""));
    if (!preset) throw new Error("That saved image is gone.");
    return matched(preset, undefined, { verify });
  };
  return { importImage, resolvePreset };
}
