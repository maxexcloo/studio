const VERSION_TOKEN = /^\d+(?:\.\d+)?$/;

/** Splits a base model name into canonical lowercase tokens, keeping decimal versions (2.1, 3.5) intact. */
function tokens(name: string): string[] {
  const spaced = name
    // Keep decimal numbers (2.1, 3.5) intact while splitting Flux.2 -> Flux 2.
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    // Split camelCase and acronym boundaries (ZImageTurbo -> Z Image Turbo, LTXV2 -> LTXV 2).
    .replace(/([a-z])(?=[A-Z])|([A-Z]+)(?=[A-Z][a-z])/g, "$1$2 ")
    // Split letter-to-digit after 2+ letters except compact parameter/mode labels like A14B or I2V.
    .replace(/([A-Za-z]{2,})(?=\d(?![A-Za-z]|\d[A-Za-z]))/g, "$1 ")
    .replace(/[\s_-]+/g, " ")
    .trim()
    .toLowerCase();
  if (!spaced) return [];
  let parts = spaced.split(" ");
  if (parts[0] === "stable" && parts[1] === "diffusion") {
    parts = parts[2] === "xl" ? ["sdxl", ...parts.slice(3)] : ["sd", ...parts.slice(2)];
  }
  if (parts.length === 1 && parts[0] === "qwen") return ["qwen", "image"];
  if (parts[0] === "qwen" && parts[1] === "image" && VERSION_TOKEN.test(parts[2] ?? ""))
    return ["qwen", ...parts.slice(2)];
  if (parts[0] === "sdxl" && parts[1] === "1.0") return ["sdxl", ...parts.slice(2)];
  if (parts[0] === "wan" && parts[1] === "video") return ["wan", ...parts.slice(2)];
  if (parts[0] === "ltxv") {
    return parts[1] && /^\d/.test(parts[1])
      ? ["ltx", ...parts.slice(1)]
      : ["ltx", "video", ...parts.slice(1)];
  }
  if (parts[0] === "mini" && parts[1] === "max" && parts[2] === "h3") return parts.slice(2);
  if ((parts[0] === "minimax" || parts[0] === "fast") && parts[1] === "h3") return parts.slice(1);
  if (parts[0] === "fasth3") return ["h3", ...parts.slice(1)];
  if (parts[0] === "hi" && parts[1] === "dream" && parts[2] === "i1")
    return ["hi", "dream", ...parts.slice(3)];
  if (parts[0] === "hidream" && parts[1] === "i1") return ["hidream", ...parts.slice(2)];
  if (parts[0] === "flux" && (parts[1] === "1" || parts[1] === "2") && parts[2]) {
    if (parts[2] === "d") parts[2] = "dev";
    else if (parts[2] === "s") parts[2] = "schnell";
  }
  return parts;
}

/**
 * Whether a LoRA for Civitai's `base` runs on a model that takes `taken`: the same name, or a
 * variant of it, across Civitai and Radiance naming differences (Flux.2 D for Flux 2, ZImageTurbo
 * for Z-Image, Wan Video 2.1 T2V for Wan 2.1, LTXV 2 for LTX-2, Qwen for Qwen-Image, MiniMax H3
 * for FastH3), but not Qwen 2.1 for Qwen 2, Illustrious for SDXL or MiniMax H3
 * Image for MiniMax H3.
 */
export function suits(base: string, taken: string) {
  const wantParts = tokens(taken),
    have = tokens(base);
  if (!wantParts.length || !have.length) return false;
  const want = wantParts.join("");
  for (let i = 1; i <= have.length; i++) {
    if (i < have.length && VERSION_TOKEN.test(have[i]!)) continue;
    // MiniMax H3 Image is a model of its own, not a variant of the H3 that makes videos.
    if (have[0] === "h3" && have[i] === "image") continue;
    if (have.slice(0, i).join("") === want) return true;
  }
  return false;
}
