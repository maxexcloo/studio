import fs from "node:fs";
import path from "node:path";

import { databaseFile, readRuntimeDocument, writeRuntimeDocument } from "../persistence/runtime.ts";

export async function migrateCivitaiPresets(dataDir, { apply = false, imageRequest } = {}) {
  let recipes = fs.existsSync(databaseFile(dataDir)) ? readRuntimeDocument(dataDir, "presets") : [];
  if (!Array.isArray(recipes)) recipes = [];
  const candidates = recipes.filter(
    (preset) => !preset.galleryItemId && preset.previewUrl && /^[1-9]\d*$/.test(preset.id),
  );
  const plan = { applied: apply, presets: candidates.map(({ id }) => id), failed: [] };
  if (!apply || !candidates.length) return plan;

  const { dataDir: galleryDir } = await import("../data-dir.js");
  if (galleryDir !== dataDir) throw new Error("The Gallery data folder must match --data-dir.");
  const { savePresetImage } = await import("./library.js");
  const { galleryItem, importedImageFile } = await import("../gallery/store.js");
  for (const preset of candidates) {
    const saved = galleryItem(`civitai:${preset.id}`);
    if (!fs.existsSync(importedImageFile(saved))) {
      try {
        await savePresetImage(preset, { imageRequest });
      } catch (error) {
        plan.failed.push({ id: preset.id, error: error.message });
        continue;
      }
    }
    recipes = recipes.filter(({ id }) => id !== preset.id);
    writeRuntimeDocument(dataDir, "presets", recipes);
    fs.rmSync(path.join(dataDir, "preset-previews", `${preset.id}.webp`), { force: true });
  }
  return plan;
}
