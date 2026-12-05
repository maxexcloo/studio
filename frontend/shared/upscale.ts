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

export function upscaleTargetLabel(target: number) {
  return `${target / 1024}K`;
}

export interface UpscaleRequest {
  galleryItemId: string;
  engine?: UpscaleEngine;
  quality?: UpscaleQuality;
  target?: 0 | UpscaleTarget;
  faceDetail?: boolean;
}

export interface UpscaleStatus {
  ok: boolean;
  engines?: UpscaleEngine[];
  engine?: UpscaleEngine;
  quality: UpscaleQuality;
  qualities: UpscaleQuality[];
  targets: UpscaleTarget[];
  ready: boolean;
  nodesInstalled: boolean;
  missingNodes: string[];
  missingModels: string[];
  substituting: boolean;
  fallbackFile: string;
  faceDetail: {
    nodesInstalled: boolean;
    missingNodes: string[];
    detectors: string[];
    samModels: string[];
    /** The catalogue download that installs a face detector, while none is installed. */
    download?: { id: string; label: string; bytes: number };
  };
}

export interface UpscaleResponse {
  ok: boolean;
  jobId: string;
  plan: {
    quality: UpscaleQuality;
    sourceWidth: number;
    sourceHeight: number;
    estimatedWidth: number;
    estimatedHeight: number;
    scale: number;
  };
  revision: number;
}
