// What sets a tile apart from the related tiles beside it, such as a LoRA's strengths: only the
// settings that differ within its run, labelled in a fixed order ("Detail 0.8 · CFG 4").
import type { StoreMedia } from "../../api/types.gen";
import { stepsLabel } from "../../lib/format";
import { modelName, type Model } from "../../queries/models";
import type { Cell } from "./layout";

/** How far back a tile looks for a related one; runs over a few prompts interleave by date. */
const REACH = 4;

/** The settings a variant can differ in, by key. */
function settings(item: StoreMedia, models: Model[] | undefined) {
  const p = item.settings;
  const loras = p.loras ?? [];
  const entries: [string, string][] = [
    ["lora", loras.length ? "" : "No LoRA"],
    ...loras.map((l): [string, string] => [
      `lora:${l.name}`,
      `${l.name.replace(/\.safetensors$/i, "")} ${Number(Number(l.strength).toFixed(2))}`,
    ]),
    ["model", modelName(models, item.model)],
    ["steps", stepsLabel(p.steps, modelName(models, item.model))],
    ["cfg", p.guidance && p.guidance > 0 ? `CFG ${p.guidance}` : ""],
    ["size", `${item.width}×${item.height}`],
    ["seed", p.seed == null ? "" : `Seed ${p.seed}`],
  ];
  return new Map(entries.filter(([, label]) => label));
}

/** The prompt as typed, so related runs match whichever settings they used. */
const promptOf = (m: StoreMedia) => {
  const typed = (m.sourceMetadata as { typedPrompt?: string } | undefined)?.typedPrompt?.trim();
  return (typed || m.prompt)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .join(", ");
};
const related = (a: StoreMedia, b: StoreMedia) =>
  a.kind === b.kind &&
  ((!!promptOf(a) && promptOf(a) === promptOf(b)) || (!!a.parentId && a.parentId === b.parentId));

/** By item id, the line under each tile naming how it differs from its run; seed-only runs get none. */
export function differences(cells: Cell[], models: Model[] | undefined) {
  const lines = new Map<number, string>();
  const runs: { items: StoreMedia[]; last: number }[] = [];
  cells.forEach((cell, index) => {
    if (cell.type !== "media") {
      for (const run of runs) run.last = -Infinity;
      return;
    }
    const run = runs.find((r) => index - r.last <= REACH && related(r.items.at(-1)!, cell.item));
    if (run) {
      run.items.push(cell.item);
      run.last = index;
    } else runs.push({ items: [cell.item], last: index });
  });
  for (const { items } of runs) {
    if (items.length < 2) continue;
    const all = items.map((m) => settings(m, models));
    const keys = [...new Set(all.flatMap((s) => [...s.keys()]))];
    const varied = keys.filter((k) => new Set(all.map((s) => s.get(k))).size > 1);
    if (varied.every((k) => k === "seed")) continue;
    items.forEach((m, i) => {
      const line = [...all[i]]
        .filter(([k]) => varied.includes(k))
        .map(([, label]) => label)
        .join(" · ");
      if (line) lines.set(m.id, line);
    });
  }
  return lines;
}
