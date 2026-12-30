import type { StoreMedia } from "../../../api/types.gen";
import { named } from "../../../data/models/models";
import { plainModelName } from "../../items/facts/facts";
import { faultOf } from "../../items/facts/origins";

const DONE: Record<string, string> = {
  animate: "Animated",
  edit: "Edited",
  extend: "Extended",
  fix: "Fixed",
  frame: "Frame from the clip",
  inpaint: "Painted in",
  recreate: "Recreated",
  upscale: "Upscaled",
  vary: "Varied",
  "video-edit": "Edited",
};
const SETTINGS = ["aspect", "guidance", "steps"] as const;
const FILLER = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "the", "to"]);
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** The words a prompt gained, or the whole prompt when most of it is new. */
function promptChange(now: string, was: string) {
  if (!now || now === was) return "";
  const old = new Set(words(was)),
    all = words(now);
  const added = [...new Set(all.filter((w) => !old.has(w) && !FILLER.has(w)))];
  if (added.length > all.length / 2) return now;
  if (added.length) return added.join(" ");
  const kept = new Set(all);
  const removed = [...new Set(words(was).filter((w) => !kept.has(w) && !FILLER.has(w)))];
  return removed.length ? `without ${removed.join(" ")}` : "";
}

const loras = (m: StoreMedia) =>
  new Map(
    (m.settings.loras ?? []).map((l) => [l.name, { ...l, shown: m.loraNames?.[l.name] || l.name }]),
  );

/** The LoRAs a version added, dropped or reweighted: "Added Film Grain", "Film Grain 0.6 → 0.8". */
function loraChanges(m: StoreMedia, parent: StoreMedia) {
  const now = loras(m),
    was = loras(parent);
  return [
    ...[...now.values()].flatMap((l) => {
      const old = was.get(l.name);
      if (!old) return [`Added ${l.shown}`];
      return old.strength === l.strength ? [] : [`${l.shown} ${old.strength} → ${l.strength}`];
    }),
    ...[...was.values()].filter((l) => !now.has(l.name)).map((l) => `Removed ${l.shown}`),
  ];
}

/** A version's references apart from its parent, which it was made from. */
const references = (m: StoreMedia, parent: StoreMedia) =>
  (m.settings.references ?? [])
    .filter((r) => r.id !== parent.id)
    .map((r) => `${r.id}:${r.role}:${r.muted ?? false}`)
    .sort()
    .join();

/**
 * What a version changed from its parent, in plain words: "Recreated on Kromafine",
 * "Edited: sunset glow · Added Film Grain · References changed", or "Fixed: Six fingers".
 */
export function change(m: StoreMedia, parent: StoreMedia) {
  // An upscale, a frame and a cut clip carry no settings of their own to compare.
  const copy = m.action === "upscale" || m.action === "frame" || m.action === "video-edit";
  const moved = m.model !== parent.model;
  // A model nothing names any more goes unnamed, never by its ID.
  const model = moved ? plainModelName(named(m.model, m.modelName) ?? "") : "";
  // A clip's prompt describes motion, not a change to the picture's.
  const prompt = copy || m.kind !== parent.kind ? "" : promptChange(m.prompt, parent.prompt);
  // A long list of scattered words says nothing, so a prompt reworded throughout is only named.
  const fault = faultOf(m);
  const listed = fault ?? (prompt === m.prompt || prompt.split(" ").length <= 6 ? prompt : "");
  const verb =
    fault !== undefined
      ? DONE.fix
      : m.action
        ? (DONE[m.action] ?? "Remade")
        : moved
          ? "Remade"
          : prompt && "Reworded";
  const changed = SETTINGS.filter(
    (k) => m.settings[k] !== undefined && m.settings[k] !== parent.settings[k],
  );
  const more = copy
    ? []
    : [
        // Another model takes its own LoRAs, so only the same model's are compared.
        ...(moved ? [] : loraChanges(m, parent)),
        references(m, parent) === references(parent, parent) ? "" : "References changed",
      ].filter(Boolean);
  const first = verb
    ? `${verb}${model ? ` on ${model}` : ""}${listed ? `: ${listed}` : ""}`
    : changed.length
      ? `Changed ${changed.join(", ")}`
      : more.length
        ? ""
        : m.settings.seed !== parent.settings.seed
          ? "New seed"
          : "Remade";
  return [first, ...more].filter(Boolean).join(" · ");
}
