export const upscaleEngines = {
  seedvr2: { label: "SeedVR2", kinds: ["image", "video"] },
  "kandinsky-image": { label: "Kandinsky ImageSR 2.0", kinds: ["image"] },
  "kandinsky-video": { label: "Kandinsky Video SR 2.0", kinds: ["video"] },
  "flashvsr-plus": { label: "FlashVSR+", kinds: ["video"] },
} as const;
export type UpscaleEngine = keyof typeof upscaleEngines;
export type UpscaleKind = "image" | "video";

export function isUpscaleEngine(value: unknown): value is UpscaleEngine {
  return typeof value === "string" && Object.hasOwn(upscaleEngines, value);
}

export function supportsUpscale(kind: UpscaleKind, engine: UpscaleEngine) {
  const kinds: readonly UpscaleKind[] = upscaleEngines[engine].kinds;
  return kinds.includes(kind);
}

export const upscaleQualities = ["fast", "balanced", "high"] as const;
export type UpscaleQuality = (typeof upscaleQualities)[number];
export const upscaleTargets = [2048, 4096] as const;
type UpscaleTarget = (typeof upscaleTargets)[number];

export interface UpscaleRequest {
  galleryItemId: string;
  engine?: UpscaleEngine;
  quality?: UpscaleQuality;
  target?: 0 | UpscaleTarget;
  faceDetail?: boolean;
}
