/** Model family recognition and the traits shared by imported profiles. */
type NativeSizes = Partial<Record<"2k" | "4k", "yes" | "maybe">>;
type Variant = {
  id: string;
  label: string;
  match?: (name: string) => boolean;
};
type Family = {
  label: string;
  kind: "image" | "video";
  sources: string[];
  clipType: string | null;
  sizeStep: number;
  variants: Variant[];
  aspectDefault?: string;
  audio?: boolean;
  excludes?: { name: RegExp; as: string };
  img2img?: boolean;
  keepsCharacters?: boolean;
  native?: NativeSizes;
  references?: number;
  refines?: { family: string; name: RegExp };
};

const speedName = /lightning|dmd2?|hyper|turbo|lcm|pcm|\d+[-_ ]?steps?|tcd|flash/i;

/**
 * Whether a family draws at 2K/4K itself, per size: "yes" where its makers
 * document that size (the size menu offers it), "maybe" where reports are
 * mixed or missing (the size menu omits it). Left
 * out only where it plainly breaks: the 1 MP generation (SD 1.5/2) at 2K, and
 * models documented at ~1 MP at 4K.
 */
const drawsNone: NativeSizes = {};
const draws2kMaybe: NativeSizes = { "2k": "maybe" };
const draws2k: NativeSizes = { "2k": "yes", "4k": "maybe" };
const draws4k: NativeSizes = { "2k": "yes", "4k": "yes" };

export const families: Record<string, Family> = {
  sd15: {
    label: "SD 1.5",
    kind: "image",
    native: drawsNone,
    sources: ["checkpoint", "unet"],
    clipType: "stable_diffusion",
    sizeStep: 8,
    img2img: true,
    variants: [
      {
        id: "fast",
        label: "Fast (LCM/Lightning)",
        match: (name) => speedName.test(name),
      },
      {
        id: "standard",
        label: "SD 1.5",
      },
    ],
  },
  sd2: {
    label: "SD 2.x",
    kind: "image",
    native: drawsNone,
    sources: ["checkpoint"],
    clipType: "stable_diffusion",
    sizeStep: 8,
    img2img: true,
    // SD 2.0 and 2.1 come as 768 px v-prediction models and 512 px "base" ones
    // (v2-1_512-ema-pruned, 512-base-ema); the weights look the same.
    variants: [
      {
        id: "base",
        label: "Base (512)",
        match: (name) => /512|(^|[^a-z])base([^a-z]|$)/i.test(name),
      },
      {
        id: "standard",
        label: "SD 2.x",
      },
    ],
  },
  sdxl: {
    label: "SDXL",
    kind: "image",
    native: draws2kMaybe,
    sources: ["checkpoint", "unet"],
    clipType: "sdxl",
    sizeStep: 8,
    img2img: true,
    variants: [
      {
        id: "turbo",
        label: "SDXL Turbo",
        match: (name) => /sd_?xl_?turbo|sdxlturbo/i.test(name),
      },
      {
        id: "hyper",
        label: "Hyper",
        match: (name) => /hyper/i.test(name),
      },
      {
        id: "dmd2",
        label: "DMD2",
        match: (name) => /dmd/i.test(name),
      },
      {
        id: "lcm",
        label: "LCM",
        match: (name) => /lcm|pcm|tcd/i.test(name),
      },
      {
        id: "lightning",
        label: "Lightning",
        match: (name) => /lightning|turbo|\d+[-_ ]?steps?/i.test(name),
      },
      {
        id: "vpred",
        label: "V-prediction",
        match: (name) => /v[-_ ]?pred/i.test(name),
      },
      {
        id: "pony",
        label: "Pony",
        match: (name) => /pony|pdxl|autismmix/i.test(name),
      },
      {
        id: "anime",
        label: "Illustrious / NoobAI",
        match: (name) => /illustrious|noob|ilxl|wai[-_]?nsfw|animagine/i.test(name),
      },
      {
        id: "standard",
        label: "SDXL",
      },
    ],
  },
  auraflow: {
    label: "Pony V7 / AuraFlow",
    kind: "image",
    native: draws2kMaybe,
    sources: ["checkpoint", "unet"],
    clipType: "stable_diffusion",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "auraflow",
        label: "AuraFlow",
        match: (name) => /auraflow/i.test(name),
      },
      {
        id: "standard",
        label: "Pony V7",
      },
    ],
  },
  sd3: {
    label: "SD 3.5",
    kind: "image",
    native: draws2kMaybe,
    sources: ["checkpoint", "unet"],
    clipType: null,
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "turbo",
        label: "Turbo",
        match: (name) => /turbo/i.test(name),
      },
      {
        id: "standard",
        label: "SD 3.5",
      },
    ],
  },
  flux1: {
    label: "FLUX.1",
    kind: "image",
    native: draws2kMaybe,
    sources: ["unet", "checkpoint"],
    clipType: "flux",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "schnell",
        label: "Schnell",
        match: (name) => /schnell/i.test(name),
      },
      {
        id: "dedistilled",
        label: "De-distilled",
        match: (name) => /de[-_ ]?distill/i.test(name),
      },
      {
        id: "fast",
        label: "Dev, fast",
        match: (name) => speedName.test(name),
      },
      {
        id: "dev",
        label: "Dev",
      },
    ],
  },
  flux2_dev: {
    label: "FLUX.2 [dev]",
    kind: "image",
    native: draws2k,
    sources: ["unet", "checkpoint"],
    clipType: "flux2",
    sizeStep: 16,
    references: 3,
    variants: [
      {
        id: "fast",
        label: "Fast",
        match: (name) => speedName.test(name),
      },
      {
        id: "dev",
        label: "Dev",
      },
    ],
  },
  flux2_klein_4b: {
    label: "FLUX.2 [klein] 4B",
    kind: "image",
    native: draws2k,
    sources: ["unet", "checkpoint"],
    clipType: "flux2",
    sizeStep: 16,
    references: 3,
    variants: [
      {
        id: "base",
        label: "Base",
        match: (name) => /base/i.test(name) && !speedName.test(name),
      },
      {
        id: "distilled",
        label: "Distilled",
      },
    ],
  },
  flux2_klein_9b: {
    label: "FLUX.2 [klein]",
    kind: "image",
    native: draws2k,
    sources: ["unet", "checkpoint"],
    clipType: "flux2",
    sizeStep: 16,
    references: 3,
    variants: [
      {
        id: "base",
        label: "Base",
        match: (name) => /base/i.test(name) && !speedName.test(name),
      },
      {
        id: "distilled",
        label: "Distilled",
      },
    ],
  },
  chroma: {
    label: "Chroma",
    kind: "image",
    native: draws2kMaybe,
    sources: ["unet", "checkpoint"],
    clipType: "chroma",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "fast",
        label: "Fast",
        match: (name) => speedName.test(name),
      },
      {
        id: "standard",
        label: "Chroma",
      },
    ],
  },
  hidream: {
    label: "HiDream I1",
    kind: "image",
    native: draws2kMaybe,
    sources: ["unet", "checkpoint"],
    clipType: null,
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "fast",
        label: "Fast",
        match: (name) => /fast/i.test(name),
      },
      {
        id: "dev",
        label: "Dev",
        match: (name) => /dev/i.test(name),
      },
      {
        id: "full",
        label: "Full",
      },
    ],
  },
  qwen_image: {
    label: "Qwen-Image",
    kind: "image",
    native: draws2kMaybe,
    sources: ["unet", "checkpoint"],
    clipType: "qwen_image",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "fast",
        label: "Lightning",
        match: (name) => speedName.test(name),
      },
      {
        id: "2512",
        label: "Qwen-Image 2512",
        match: (name) => /2512/.test(name),
      },
      {
        id: "standard",
        label: "Qwen-Image",
      },
    ],
  },
  qwen_image_21: {
    label: "Qwen-Image 2.1",
    kind: "image",
    native: draws2k,
    sources: ["unet", "checkpoint"],
    clipType: "qwen_image",
    sizeStep: 32,
    references: 3,
    // Characters go here first: it kept one face, hair and build across new outfits and scenes on
    // live, where FLUX.2 [klein] drifted more and MOSS changed the face (shared/characters.ts).
    keepsCharacters: true,
    variants: [
      {
        id: "turbo",
        label: "Qwen-Image 2.1 Turbo",
        match: (name) => /turbo/i.test(name),
      },
      {
        id: "standard",
        label: "Qwen-Image 2.1",
      },
    ],
  },
  zimage: {
    label: "Z-Image",
    kind: "image",
    native: draws2k,
    sources: ["unet", "checkpoint"],
    clipType: "lumina2",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "base",
        label: "Base",
        match: (name) => isZImageBase(name),
      },
      {
        id: "turbo",
        label: "Turbo",
      },
    ],
  },
  krea2: {
    label: "Krea 2",
    kind: "image",
    native: draws2k,
    sources: ["unet", "checkpoint"],
    clipType: "krea2",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "raw",
        label: "Raw",
        match: (name) => isKrea2Raw(name),
      },
      {
        id: "turbo",
        label: "Turbo",
      },
    ],
  },
  anima: {
    label: "Anima",
    kind: "image",
    native: draws2kMaybe,
    sources: ["unet", "checkpoint"],
    clipType: "stable_diffusion",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "turbo",
        label: "Turbo",
        match: (name) => speedName.test(name),
      },
      {
        id: "standard",
        label: "Anima",
      },
    ],
  },
  wan21: {
    label: "Wan 2.1",
    kind: "video",
    sources: ["unet", "checkpoint"],
    clipType: "wan",
    sizeStep: 16,
    variants: [
      {
        id: "fast",
        label: "Fast",
        match: (name) => speedName.test(name) || /causvid|lightx2v|self[-_]?forcing/i.test(name),
      },
      {
        id: "standard",
        label: "Wan 2.1",
      },
    ],
  },
  wan22_5b: {
    label: "Wan 2.2 5B",
    kind: "video",
    sources: ["unet", "checkpoint"],
    clipType: "wan",
    sizeStep: 32,
    variants: [
      {
        id: "fast",
        label: "Fast",
        match: (name) => speedName.test(name),
      },
      {
        id: "standard",
        label: "Wan 2.2 5B",
      },
    ],
  },
  wan22_14b: {
    label: "Wan 2.2 14B",
    kind: "video",
    sources: ["unet"],
    // Wan 2.1 14B and Wan 2.2 14B share every key; the high/low-noise pair is a naming convention.
    refines: { family: "wan21", name: /(high|low)[-_ ]?noise/i },
    clipType: "wan",
    sizeStep: 16,
    variants: [
      {
        id: "fast",
        label: "Fast (4-step)",
        match: (name) => speedName.test(name) || /lightx2v|rapid/i.test(name),
      },
      {
        id: "standard",
        label: "Wan 2.2 14B",
      },
    ],
  },
  wan22_14b_i2v: {
    label: "Wan 2.2 14B I2V",
    kind: "video",
    sources: ["unet"],
    refines: { family: "wan22_14b", name: /i2v/i },
    // Wan 2.2 Fun inpaint shares this layout exactly; it needs its own nodes.
    excludes: { name: /fun[-_ ]|inpaint|camera|control|vace|animate|s2v/i, as: "wan_other" },
    clipType: "wan",
    sizeStep: 16,
    variants: [
      {
        id: "fast",
        label: "Fast (4-step)",
        match: (name) => speedName.test(name) || /lightx2v|rapid/i.test(name),
      },
      {
        id: "standard",
        label: "Wan 2.2 14B I2V",
      },
    ],
  },
  hunyuan15: {
    label: "HunyuanVideo 1.5",
    kind: "video",
    sources: ["unet", "checkpoint"],
    clipType: "hunyuan_video_15",
    sizeStep: 16,
    variants: [
      {
        id: "fast",
        label: "Fast (4-step)",
        match: (name) => speedName.test(name) || /lightx2v/i.test(name),
      },
      {
        id: "cfg_distilled_720",
        label: "720p CFG-distilled",
        match: (name) => /cfg[-_ ]?distill/i.test(name) && /720p/i.test(name),
      },
      {
        id: "cfg_distilled",
        label: "CFG-distilled",
        match: (name) => /cfg[-_ ]?distill/i.test(name),
      },
      {
        id: "p720",
        label: "720p",
        match: (name) => /720p/i.test(name),
      },
      {
        id: "standard",
        label: "HunyuanVideo 1.5",
      },
    ],
  },
  hunyuan15_i2v: {
    label: "HunyuanVideo 1.5 I2V",
    kind: "video",
    sources: ["unet", "checkpoint"],
    refines: { family: "hunyuan15", name: /i2v/i },
    clipType: "hunyuan_video_15",
    sizeStep: 16,
    variants: [
      {
        id: "step_distilled",
        label: "Step-distilled",
        match: (name) => /step[-_ ]?distill/i.test(name) || speedName.test(name),
      },
      {
        id: "cfg_distilled_720",
        label: "720p CFG-distilled",
        match: (name) => /cfg[-_ ]?distill/i.test(name) && /720p/i.test(name),
      },
      {
        id: "cfg_distilled",
        label: "CFG-distilled",
        match: (name) => /cfg[-_ ]?distill/i.test(name),
      },
      {
        id: "p720",
        label: "720p",
        match: (name) => /720p/i.test(name),
      },
      {
        id: "standard",
        label: "HunyuanVideo 1.5 I2V",
      },
    ],
  },
  minimax_h3: {
    label: "MiniMax H3",
    kind: "video",
    sources: ["unet", "checkpoint"],
    audio: true,
    clipType: "minimax",
    sizeStep: 32,
    aspectDefault: "16:9",
    references: 3,
    variants: [
      {
        id: "reference",
        label: "MiniMax H3 Reference",
        match: (name) => /ref2va/i.test(name),
      },
      {
        id: "fast",
        label: "Turbo",
        match: (name) => speedName.test(name),
      },
      {
        id: "standard",
        label: "MiniMax H3",
      },
    ],
  },
  minimax_h3_image: {
    label: "MiniMax H3 Image",
    kind: "image",
    native: draws4k,
    sources: ["unet"],
    refines: { family: "minimax_h3", name: /minimax[-_ ]?h3[-_ ]?image/i },
    clipType: "minimax",
    sizeStep: 32,
    references: 16,
    variants: [
      {
        id: "standard",
        label: "MiniMax H3 Image",
      },
    ],
  },
  lumina2: {
    label: "Lumina Image 2.0",
    kind: "image",
    native: draws2kMaybe,
    sources: ["checkpoint", "unet"],
    clipType: "lumina2",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "neta",
        label: "Neta Lumina / NetaYume",
        match: (name) => /neta|yume/i.test(name),
      },
      {
        id: "standard",
        label: "Lumina Image 2.0",
      },
    ],
  },
  mage_flow: {
    label: "MageFlow",
    kind: "image",
    native: draws2k,
    sources: ["unet"],
    clipType: "mage",
    sizeStep: 16,
    variants: [
      {
        id: "turbo",
        label: "Turbo",
        match: (name) => speedName.test(name),
      },
      {
        id: "standard",
        label: "MageFlow",
      },
    ],
  },
  ernie: {
    label: "ERNIE-Image",
    kind: "image",
    native: draws2kMaybe,
    sources: ["unet"],
    clipType: "flux2",
    sizeStep: 16,
    img2img: true,
    variants: [
      {
        id: "turbo",
        label: "Turbo",
        match: (name) => speedName.test(name),
      },
      {
        id: "standard",
        label: "ERNIE-Image",
      },
    ],
  },
  sana: {
    label: "Sana",
    kind: "image",
    native: draws2kMaybe,
    sources: ["sana", "sana_diffusers", "checkpoint"],
    clipType: null,
    sizeStep: 32,
    variants: [
      {
        id: "sprint",
        label: "Sprint",
        match: (name) => /sprint/i.test(name),
      },
      {
        id: "4k",
        label: "4K",
        match: (name) => /4k/i.test(name),
      },
      {
        id: "2k",
        label: "2K",
        match: (name) => /2k/i.test(name),
      },
      {
        id: "512",
        label: "512px",
        match: (name) => /512px/i.test(name),
      },
      // Sana 1.0 1.6B at 1024: 20 blocks without SANA 1.5's q/k norms.
      {
        id: "1600m",
        label: "1.6B",
        match: (name) => /1600m|1[._]6b/i.test(name) && !/1[._]5/.test(name),
      },
      {
        id: "standard",
        label: "Sana",
      },
    ],
  },
  flux3: {
    label: "FLUX.3 [klein]",
    kind: "image",
    native: draws4k,
    sources: ["unet", "checkpoint"],
    clipType: "flux3",
    sizeStep: 16,
    references: 3,
    variants: [
      {
        id: "base",
        label: "Base",
        match: (name) => /(^|[^a-z])base([^a-z]|$)/i.test(name),
      },
      {
        id: "distilled",
        label: "Klein",
      },
    ],
  },
  moss_image: {
    label: "MOSS-Image",
    kind: "image",
    native: { "2k": "yes" },
    sources: ["unet"],
    clipType: "moss_image",
    sizeStep: 16,
    references: 4,
    variants: [
      {
        id: "base",
        label: "Base",
        match: (name) => /(^|[^a-z])base([^a-z]|$)/i.test(name),
      },
      {
        id: "sft",
        label: "SFT",
      },
    ],
  },
};

/* ------------------------------------------------------------ Names */

function isKrea2Raw(name = "") {
  const base = String(name).split(/[\\/]/).pop() || "";
  return /raw|base/i.test(base) && !/turbo|tdm|distill/i.test(base);
}

function isZImageBase(name = "") {
  const base = String(name).split(/[\\/]/).pop() || "";
  if (/turbo|distill|lightning|\d+[-_ ]?steps?/i.test(base)) return false;
  if (/base|raw/i.test(base)) return true;
  return /^z[-_ ]?image(?:[-_](?:bf16|fp16|fp32|fp8\w*|nvfp4|int8\w*|scaled|e4m3fn))*\.safetensors$/i.test(
    base,
  );
}

/** Filename guesses, for when the weights are out of reach (a remote ComfyUI). */
export function familyFromName(name = "", source = "unet") {
  const base = String(name).split(/[\\/]/).pop() || "";
  const tests: [string, RegExp][] = [
    ["sana", /(^|[^a-z])sana([^a-z]|$)/i],
    ["moss_image", /moss[-_ ]?image/i],
    ["flux3", /flux[-_. ]?3/i],
    ["mage_flow", /mage[-_ ]?flow/i],
    ["ernie", /(^|[^a-z])ernie([^a-z]|$)/i],
    ["lumina2", /lumina|neta[-_ ]?yume|netayume|neta[-_ ]?lumina/i],
    ["minimax_h3_image", /minimax[-_ ]?h3[-_ ]?image/i],
    ["minimax_h3", /minimax[-_ ]?h3|\bh3[-_]/i],
    ["wan22_14b", /wan[-_ ]?2[._]?2.*(high|low)[-_ ]?noise|(high|low)[-_ ]?noise.*wan/i],
    ["wan22_5b", /wan[-_ ]?2[._]?2.*5b|ti2v/i],
    ["wan21", /wan[-_ ]?2[._]?1.*t2v|wan.*t2v/i],
    ["hunyuan15", /hunyuan[-_ ]?video[-_ ]?1[._]?5|hunyuanvideo1\.?5/i],
    ["qwen_image_21", /qwen[-_ ]?image[-_ ]?2[._]?1/i],
    ["qwen_image", /qwen[-_ ]?image/i],
    ["krea2", /krea/i],
    ["flux2_klein_9b", /klein.*9b/i],
    ["flux2_klein_4b", /klein/i],
    ["flux2_dev", /flux[-_. ]?2/i],
    ["chroma", /chroma/i],
    ["hidream", /hidream/i],
    ["zimage", /z[-_ ]?image|z[-_ ]?anime/i],
    ["anima", /\banima/i],
    ["flux1", /flux|schnell/i],
    ["sd3", /sd[-_ ]?3|stable[-_ ]?diffusion[-_ ]?3/i],
    // Only a name that starts as Pony V7 does ("pony-v7-base"): SDXL merges named
    // "CyberRealistic Pony v7" or "ponyXL v7" are SDXL.
    ["auraflow", /^(?!.*xl)pony[-_ ]?(diffusion[-_ ]?)?v7(?!\d)|auraflow/i],
    ["sdxl", /xl|pony|illustrious|noob|animagine/i],
    ["sd15", /sd[-_ ]?1[._]?5|v1[-_]5/i],
  ];
  for (const [family, pattern] of tests) {
    // "flux1-krea-dev" is Flux, not Krea 2.
    if (family === "krea2" && /flux|krea[-_ .]?1(?!\d)/i.test(base)) continue;
    if (pattern.test(base)) return family;
  }
  // Anything else in checkpoints/ is most likely an SD-family all-in-one.
  return source === "checkpoint" ? "sdxl_or_sd15" : "";
}

/* ------------------------------------------------------------ Quantized files */

/** Which quantized format a file is in, by name. "" for anything ComfyUI loads natively. */
export function quantFromName(name = "") {
  const base = String(name).split(/[\\/]/).pop() || "";
  if (/svdq|nunchaku/i.test(base)) return "svdq";
  if (/(^|[^a-z])(bnb[-_]?)?nf4([^a-z]|$)/i.test(base)) return "nf4";
  return "";
}

/**
 * The family a detected one narrows to by name (see `refines`): Wan 2.1 14B
 * named high/low noise is Wan 2.2 14B, and HunyuanVideo 1.5 named i2v is its
 * image-to-video model.
 */
export function refinedFamily(familyId = "", name = "") {
  const base = String(name).split(/[\\/]/).pop() || "";
  let id = familyId;
  for (let step = 0; step < 4; step += 1) {
    const next = Object.entries(families).find(
      ([, spec]) => spec.refines?.family === id && spec.refines.name.test(base),
    );
    if (!next) break;
    id = next[0];
  }
  // A sibling with the very same layout that only its name gives away, and that runs elsewhere.
  const excludes = families[id]?.excludes;
  return excludes && excludes.name.test(base) ? excludes.as : id;
}

/** The variant of a family a file is, by name. */
export function variantFor(familyId: string, name = "") {
  const family = families[familyId];
  if (!family) return null;
  const base = String(name).split(/[\\/]/).pop() || "";
  return (
    family.variants.find((variant) => !variant.match || variant.match(base)) ||
    family.variants.at(-1)
  );
}
