import { isCloudProfile } from "../../shared/profiles.ts";
import { profileImageSize, profileStartingCanvas } from "../../shared/resolution.ts";
import { workSettings } from "../../shared/work-defaults.ts";

type CanvasProfile = Parameters<typeof profileStartingCanvas>[0];
type Dimensions = { width: unknown; height: unknown };

/** Each kind's default model for everyone; its side is where that kind runs (Settings › Where Work Runs); `edit` is the image model edits with references start on. */
export const mediaDefaultProfileKeys = {
  edit: "STUDIO_DEFAULT_EDIT_PROFILE",
  image: "STUDIO_DEFAULT_IMAGE_PROFILE",
  video: "STUDIO_DEFAULT_VIDEO_PROFILE",
};
export const defaultTextProfileKey = "STUDIO_DEFAULT_TEXT_PROFILE";
/** Where text work runs: the side of the default text profile, Cloud unless it is local. */
export const defaultTextSide = (environment = process.env) =>
  environment[defaultTextProfileKey]?.startsWith("local/") ? "local" : "cloud";

/** Fit a reference's proportions to the canvas budget and both dimension limits together. */
export function referenceImageSize(
  profile: CanvasProfile | undefined,
  reference: Partial<Dimensions> | null | undefined,
  { pixels, resize = true }: { pixels?: number; resize?: boolean } = {},
) {
  const width = Number(reference?.width);
  const height = Number(reference?.height);
  if (![width, height].every((value) => Number.isFinite(value) && value > 0)) return null;
  const defaults = profileImageSize(profile);
  const budget = Number(pixels) > 0 ? Number(pixels) : defaults.width * defaults.height;
  const ranges = (["width", "height"] as const).map((key) => {
    const range = profile?.constraints?.[key] || {};
    const step = Number(range.step) || 8;
    return {
      min: Math.ceil((range.min ?? 64) / step) * step,
      max: Math.floor((range.max ?? 4096) / step) * step,
      step,
    };
  });
  if (ranges.some((range) => range.min > range.max)) return null;
  const [w, h] = ranges;
  const minScale = Math.max(w.min / width, h.min / height);
  const maxScale = Math.min(w.max / width, h.max / height);
  let scale = resize ? Math.min(1, Math.sqrt(budget / (width * height))) : 1;
  // Some fixed or unusually narrow ranges cannot represent the source ratio.
  scale =
    minScale <= maxScale
      ? Math.max(minScale, Math.min(maxScale, scale))
      : Math.min(maxScale, scale);
  const snap = (value: number, range: (typeof ranges)[number]) =>
    Math.max(range.min, Math.min(range.max, Math.round(value / range.step) * range.step));
  return { width: snap(width * scale, w), height: snap(height * scale, h) };
}

const orientations = {
  landscape: "landscape",
  wide: "landscape",
  horizontal: "landscape",
  portrait: "portrait",
  tall: "portrait",
  vertical: "portrait",
  square: "square",
} as const;
/**
 * The width and height for an aspect ("landscape", "portrait", "square" or a ratio such as 16:9):
 * the profile's own preset for the aspect, which the run's resolution then scales. Without an
 * aspect, use the same starting canvas as the composer.
 */
export function profileAspectSize(profile: CanvasProfile, { aspect }: { aspect?: string } = {}) {
  if (!aspect) return profileStartingCanvas(profile);
  const defaults = profile.defaults || {};
  const presets = (profile.aspectPresets || []).filter((item) => item.w > 0 && item.h > 0);
  let width = Number(defaults.width) || 1024;
  let height = Number(defaults.height) || width;
  const key = String(aspect).trim().toLowerCase().slice(0, 20);
  const named = presets.find((item) => item.label.toLowerCase() === key);
  if (named) return { width: named.w, height: named.h };
  const orientation = Object.hasOwn(orientations, key)
    ? orientations[key as keyof typeof orientations]
    : undefined;
  const ratio = /^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/.exec(key);
  if (!orientation && !(ratio && Number(ratio[1]) > 0 && Number(ratio[2]) > 0))
    throw new Error(
      `Choose aspect from ${[...presets.map((item) => item.label), "landscape", "portrait", "square"].join(", ")}.`,
    );
  const shape = (w: number, h: number) => (w > h ? "landscape" : w < h ? "portrait" : "square");
  const wanted = ratio ? Number(ratio[1]) / Number(ratio[2]) : 1;
  // The profile's own preset when one fits, in its own order; otherwise the ratio at its default pixel count.
  const preset = orientation
    ? presets.find((item) => shape(item.w, item.h) === orientation)
    : presets.find((item) => Math.abs(Math.log(item.w / item.h) - Math.log(wanted)) < 0.02);
  if (preset) ({ w: width, h: height } = preset);
  else {
    const [rw, rh] = orientation
      ? { landscape: [16, 9], portrait: [9, 16], square: [1, 1] }[orientation]
      : [wanted, 1];
    const fitted = referenceImageSize(profile, { width: rw * 1000, height: rh * 1000 });
    if (fitted) ({ width, height } = fitted);
  }
  return { width, height };
}

// Settings › Where Work Runs: how new work starts for everyone, saved as deployment settings
// (deployment-settings.ts). Each kind's default model (`mediaDefaultProfileKeys` and the text
// profile) says where it runs; `workSettings` (shared/work-defaults.ts) holds the rest.

/** Why `value` can't be saved for `name`; "" when it can. */
export function workSettingError(name: keyof typeof workSettings, value: unknown) {
  const { choices } = workSettings[name];
  return choices.some((choice) => choice === value) ? "" : `Set ${name} to ${choices.join(", ")}.`;
}

/** Each setting's value now: Video Length null for Auto, Dream's backends Local until set. */
export function workDefaults() {
  const { videoSeconds, dreamImageBackend, dreamVideoBackend } = workSettings;
  return {
    videoSeconds: Number(process.env[videoSeconds.key]) || null,
    dreamImageBackend: process.env[dreamImageBackend.key] || "local",
    dreamVideoBackend: process.env[dreamVideoBackend.key] || "local",
  };
}

/** The Dream settings Where Work Runs decides for every account. */
export function dreamWorkSettings() {
  const work = workDefaults();
  return {
    imageBackend: work.dreamImageBackend === "cloud" ? ("cloud" as const) : ("local" as const),
    videoBackend: work.dreamVideoBackend === "cloud" ? ("cloud" as const) : ("local" as const),
    videoSeconds: work.videoSeconds ?? 0,
  };
}

/** Each kind's default model by the side it runs on, for Dream and Animate. */
export function defaultSides(profiles: { id: string; family?: string; provider?: string }[] = []) {
  const side = (kind: "image" | "video"): { cloud?: string; local?: string } => {
    const id = process.env[mediaDefaultProfileKeys[kind]];
    if (!id) return {};
    const profile = profiles.find((entry) => entry.id === id) ?? { id };
    return { [isCloudProfile(profile) ? "cloud" : "local"]: id };
  };
  return { image: side("image"), video: side("video") };
}
