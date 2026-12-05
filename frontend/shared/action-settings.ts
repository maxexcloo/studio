import { maxImageCount } from "./resolution.ts";
import {
  type UpscaleEngine,
  type UpscaleQuality,
  type UpscaleRequest,
  isUpscaleEngine,
  supportsUpscale,
  upscaleQualities,
  upscaleTargets,
} from "./upscale.ts";

export interface ActionSettings {
  "animate-length": number | null;
  "animate-profile": string | null;
  "animate-review": boolean;
  "edit-profile": string | null;
  "recreate-count": number | null;
  "upscale-engine-image": UpscaleEngine;
  "upscale-engine-video": UpscaleEngine;
  "upscale-face-detail": boolean;
  "upscale-quality": UpscaleQuality;
  "upscale-size": NonNullable<UpscaleRequest["target"]>;
  "viewer-review-first": boolean | null;
}

export const actionSettingDefaults: ActionSettings = {
  "animate-length": null,
  "animate-profile": null,
  "animate-review": false,
  "edit-profile": null,
  "recreate-count": null,
  "upscale-engine-image": "seedvr2",
  "upscale-engine-video": "seedvr2",
  "upscale-face-detail": false,
  "upscale-quality": "balanced",
  "upscale-size": 0,
  "viewer-review-first": null,
};

export function validActionSetting(name: string, value: unknown) {
  switch (name) {
    case "animate-length":
      return value === null || (typeof value === "number" && Number.isFinite(value) && value > 0);
    case "animate-profile":
    case "edit-profile":
      return (
        value === null || (typeof value === "string" && value.length > 0 && value.length <= 256)
      );
    case "animate-review":
    case "upscale-face-detail":
      return typeof value === "boolean";
    case "recreate-count":
      return (
        value === null ||
        (typeof value === "number" &&
          Number.isInteger(value) &&
          value > 0 &&
          value <= maxImageCount)
      );
    case "upscale-engine-image":
      return isUpscaleEngine(value) && supportsUpscale("image", value);
    case "upscale-engine-video":
      return isUpscaleEngine(value) && supportsUpscale("video", value);
    case "upscale-quality":
      return upscaleQualities.some((quality) => quality === value);
    case "upscale-size":
      return value === 0 || upscaleTargets.some((size) => size === value);
    case "viewer-review-first":
      return value === null || typeof value === "boolean";
    default:
      return false;
  }
}
