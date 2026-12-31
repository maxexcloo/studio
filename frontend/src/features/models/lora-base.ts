// Which models run a LoRA, by the base model it was made for and whether that makes images or videos.
// `suits` keeps the same rules as the server's BaseSuits (internal/modelnames/bases.go).
import type { LibraryEntry } from "../../api/types.gen";
import { dataOf } from "../../app/library/library-data";
import type { Model } from "../../queries/models/models";

const VERSION_TOKEN = /^\d+(?:\.\d+)?$/;

type Kind = "image" | "video";
/** The words of a base model's name that say what it makes. */
const KIND_WORDS = new Map<string, Kind>([
  ...["image", "t2i", "i2i"].map((word) => [word, "image"] as const),
  ...["video", "t2v", "i2v", "fl2v", "ref2v", "ti2v", "ltxv"].map(
    (word) => [word, "video"] as const,
  ),
]);

/** Splits a base model name into its own lowercase words, keeping decimal versions (2.1, 3.5) intact. */
function words(name: string): string[] {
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
  return spaced ? spaced.split(" ") : [];
}

/** A name's words with each family's spellings made one. */
function canonical(name: string[]): string[] {
  let parts = [...name];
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

/** Each name as read once: the lists here ask of the same few names for every LoRA and model. */
const read = new Map<string, { parts: string[]; kind?: Kind }>();
function reading(name: string) {
  let known = read.get(name);
  if (!known) {
    const own = words(name),
      parts = canonical(own);
    const said = own.findLast((word) => KIND_WORDS.has(word));
    known = {
      parts,
      kind: said ? KIND_WORDS.get(said) : parts[0] === "h3" ? "video" : undefined,
    };
    read.set(name, known);
  }
  return known;
}

/**
 * What a base model's name says it makes, by the last word that says (Image to Video makes videos);
 * undefined where it doesn't say. H3 makes videos unless its name says images.
 */
export const baseKind = (base: string) => reading(base).kind;

/**
 * Whether a LoRA for Civitai's `base` runs on a model that takes `taken`: the same name, or a
 * variant of it, across Civitai and Radiance naming differences (Flux.2 D for Flux 2, ZImageTurbo
 * for Z-Image, Wan Video 2.1 T2V for Wan 2.1, LTXV 2 for LTX-2, Qwen for Qwen-Image, MiniMax H3
 * for FastH3), but not Qwen 2.1 for Qwen 2 or Illustrious for SDXL, nor one that makes images for
 * one that makes videos (MiniMax H3 Turbo Image for MiniMax H3, Flux 3 Video for Flux 3).
 */
export function suits(base: string, taken: string) {
  let { parts: have } = reading(base),
    { parts: want } = reading(taken);
  if (!want.length || !have.length) return false;
  const makes = baseKind(base);
  // Wan 2.1 and LTX-2 make videos without saying so.
  const takes = baseKind(taken) ?? (["wan", "ltx"].includes(want[0]!) ? "video" : undefined);
  if ((makes && takes && makes !== takes) || (makes === "video" && !takes)) return false;
  // H3's two models are told apart by kind alone, wherever and however a name says it.
  if (have[0] === "h3" && want[0] === "h3") {
    have = have.filter((word) => !KIND_WORDS.has(word));
    want = want.filter((word) => !KIND_WORDS.has(word));
  }
  const target = want.join("");
  for (let i = 1; i <= have.length; i++) {
    if (i < have.length && VERSION_TOKEN.test(have[i]!)) continue;
    if (have.slice(0, i).join("") === target) return true;
  }
  return false;
}

type Runner = Pick<Model, "family" | "loraBases"> & {
  capabilities: Pick<Model["capabilities"], "kind">;
};
/** The base model a LoRA was made for, as its record says it, else its source. */
export const loraBase = (e: LibraryEntry) => dataOf(e).base || e.source?.baseModel || "";
const clashes = (m: Runner, base: string) => {
  const kind = baseKind(base);
  return !!kind && kind !== m.capabilities.kind;
};
const ofFamily = (m: Runner, e: LibraryEntry) => !!m.family && m.family === dataOf(e).family;

/** Whether a model runs a LoRA: by its base model, or by its family where no base is known. */
export function runsLora(m: Runner, e: LibraryEntry) {
  const base = loraBase(e);
  if (!base) return ofFamily(m, e);
  return !clashes(m, base) && !!m.loraBases?.some((taken) => suits(base, taken));
}

/**
 * What the models that run a LoRA make, images before video: those that take its base model, else
 * those of its family that its base doesn't rule out. Unknown while no model here is either.
 */
export function loraKind(models: Runner[], e: LibraryEntry) {
  const base = loraBase(e);
  const exact = models.filter((m) => runsLora(m, e));
  const kinds = (
    exact.length ? exact : models.filter((m) => ofFamily(m, e) && !clashes(m, base))
  ).map((m) => m.capabilities.kind);
  return (["image", "video"] as const).find((k) => kinds.includes(k));
}
