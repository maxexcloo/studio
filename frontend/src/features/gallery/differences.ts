// What sets a tile apart from the related tiles beside it, such as a LoRA's strengths: only the
// settings that differ within its run, labelled in a fixed order ("LoRA Detail 0.8 · CFG 4").
import type { StoreMedia } from "../../api/types.gen";
import { stepsLabel } from "../../lib/format";
import { modelName, type Model } from "../../queries/models";
import type { Cell } from "./layout";

/** How far back a tile looks for a related one; runs over a few prompts interleave by date. */
const REACH = 4;

/** What a tile is compared by, read once per item: its settings never change. */
type Facts = {
  id: number;
  kind: string;
  prompt: string;
  parentId?: number;
  model: string;
  steps?: number;
  loras: [string, string][];
  rest: [string, string][];
  /** The lines last worked out for the run this tile starts, and what they were worked out for. */
  run?: { key: string; lines: [number, string][] };
};
const known = new WeakMap<StoreMedia, Facts>();

function factsOf(item: StoreMedia): Facts {
  let facts = known.get(item);
  if (facts) return facts;
  const p = item.settings;
  const loras = p.loras ?? [];
  facts = {
    id: item.id,
    kind: item.kind,
    prompt: promptOf(item),
    parentId: item.parentId,
    model: item.model,
    steps: p.steps,
    loras: [
      ["lora", loras.length ? "" : "No LoRA"],
      ...loras.map((l): [string, string] => [
        `lora:${l.name}`,
        `LoRA ${l.name.replace(/\.safetensors$/i, "")} ${Number(Number(l.strength).toFixed(2))}`,
      ]),
    ],
    rest: [
      ["cfg", p.guidance && p.guidance > 0 ? `CFG ${p.guidance}` : ""],
      ["size", `Size ${item.width}×${item.height}`],
      ["seed", p.seed == null ? "" : `Seed ${p.seed}`],
    ],
  };
  known.set(item, facts);
  return facts;
}

/** The settings a variant can differ in, by key. */
function settings(f: Facts, models: Model[] | undefined) {
  const entries: [string, string][] = [
    ["model", `Model ${modelName(models, f.model)}`],
    ...f.loras,
    ["steps", stepsLabel(f.steps, modelName(models, f.model))],
    ...f.rest,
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
const related = (a: Facts, b: Facts) =>
  a.kind === b.kind &&
  ((!!a.prompt && a.prompt === b.prompt) || (!!a.parentId && a.parentId === b.parentId));

/** By item id, the line under each tile naming how it differs from its run; seed-only runs get none. */
export function differences(cells: Cell[], models: Model[] | undefined) {
  const lines = new Map<number, string>();
  const runs: Facts[][] = [];
  // Runs a tile can still join, with the index of each one's latest tile.
  let open: { run: Facts[]; last: number }[] = [];
  cells.forEach((cell, index) => {
    if (cell.type !== "media") {
      open = [];
      return;
    }
    const facts = factsOf(cell.item);
    open = open.filter((r) => index - r.last <= REACH);
    const run = open.find((r) => related(r.run.at(-1)!, facts));
    if (run) {
      run.run.push(facts);
      run.last = index;
    } else {
      const fresh = [facts];
      runs.push(fresh);
      open.push({ run: fresh, last: index });
    }
  });
  const named = models?.map((m) => `${m.id}\0${m.name}`).join("\n") ?? "";
  for (const items of runs) {
    if (items.length < 2) continue;
    const key = `${items.map((f) => f.id).join()}\n${named}`;
    if (items[0].run?.key !== key) items[0].run = { key, lines: runLines(items, models) };
    for (const [id, line] of items[0].run!.lines) lines.set(id, line);
  }
  return lines;
}

function runLines(items: Facts[], models: Model[] | undefined): [number, string][] {
  const all = items.map((f) => settings(f, models));
  const keys = [...new Set(all.flatMap((s) => [...s.keys()]))];
  const varied = keys.filter((k) => new Set(all.map((s) => s.get(k))).size > 1);
  if (varied.every((k) => k === "seed")) return [];
  return items.flatMap((f, i): [number, string][] => {
    const line = [...all[i]]
      .filter(([k]) => varied.includes(k))
      .map(([, label]) => label)
      .join(" · ");
    return line ? [[f.id, line]] : [];
  });
}
