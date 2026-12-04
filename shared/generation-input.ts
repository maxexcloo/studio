import type { MediaKind, ReferenceAsset } from "./media.ts";
import type { Resolution } from "./resolution.ts";

export interface ComposerInput extends Record<string, unknown> {
  kind: MediaKind;
  profileId: string;
  prompt: string;
  negative: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed: string | number;
  count: number;
  denoise?: number;
  fps: number;
  frames: number;
  /** `triggers`: all the LoRA's trigger words (true or unset), none (false) or the ones listed. */
  loras: { name: string; strength: number; enabled: boolean; triggers?: boolean | string[] }[];
  referenceAssets: { slot: string; assetId: string; strength?: number }[];
  referenceDetails?: ReferenceAsset[];
  textEncoder?: string;
  textEncoders?: string[];
  weightDtype?: string;
  /** The size tier; width and height give only the shape where it applies (shared/resolution.ts). */
  resolutionTier?: Resolution;
  /** False makes a silent video where the profile makes sound (`capabilities.sound`). */
  sound?: boolean;
  audioGuide?: { assetId: string; frame?: number };
  /** True draws a transparent background where the profile can (`capabilities.transparent`). */
  transparent?: boolean;
}
