// What sets a tile apart from the related tiles beside it, such as a LoRA's strengths: only the
// settings that differ within its run, in a fixed order. Desktop writes them under the tile
// ("Detail 0.8 · CFG 4"); a phone tile shows the shortest of them as a badge.
import type { StoreMedia } from "../../api/types.gen";
import { stepsLabel } from "../../lib/format";
import type { Cell } from "./layout";

/** What a tile differs in from its run, and its phone badge. */
export type Differs = { parts: Part[]; badge: string };

/** A setting a tile differs in: its name, its value, how a line writes it and the badge's shorter form. */
export type Part = { label: string; value: string; text: string; short: string };
const part = (label: string, value: string, text: string, short = text): Part => ({
  label,
  value,
  text,
  short,
});

/** How far back a tile looks for a related one; runs over a few prompts interleave by date. */
const REACH = 4;

/** What a tile is compared by, read once per item: its settings never change. */
type Facts = {
  id: number;
  kind: string;
  prompt: string;
  parentId?: number;
  /** The model as its Library record names it. */
  model: string;
  steps?: number;
  /** The prompt's comma-separated phrases, so a run of edited prompts shows the words each adds. */
  words: [string, Part][];
  loras: [string, Part][];
  rest: [string, Part | undefined][];
  /** What the run this tile starts differs in, and what it was worked out for. */
  run?: { key: string; differs: [number, Differs][] };
};
const known = new WeakMap<StoreMedia, Facts>();

function factsOf(item: StoreMedia): Facts {
  let facts = known.get(item);
  if (facts) return facts;
  const p = item.settings;
  const loras = p.loras ?? [];
  const prompt = promptOf(item);
  facts = {
    id: item.id,
    kind: item.kind,
    prompt,
    parentId: item.parentId,
    model: item.modelName,
    steps: p.steps,
    words: prompt
      .split(", ")
      .filter(Boolean)
      .map((w): [string, Part] => [`word:${w}`, part("Prompt", w, w)]),
    loras: loras.length
      ? loras.map((l): [string, Part] => {
          const name = item.loraNames?.[l.name] ?? l.name.replace(/\.safetensors$/i, "");
          const value = `${name} ${Number(Number(l.strength).toFixed(2))}`;
          return [`lora:${l.name}`, part("LoRA", value, `LoRA ${value}`, value)];
        })
      : [["lora", part("LoRA", "None", "No LoRA")]],
    rest: [
      [
        "cfg",
        p.guidance && p.guidance > 0
          ? part("CFG", `${p.guidance}`, `CFG ${p.guidance}`)
          : undefined,
      ],
      [
        "size",
        part(
          "Size",
          `${item.width} × ${item.height}`,
          `Size ${item.width} × ${item.height}`,
          `${item.width} × ${item.height}`,
        ),
      ],
      ["seed", p.seed == null ? undefined : part("Seed", `${p.seed}`, `Seed ${p.seed}`)],
    ],
  };
  known.set(item, facts);
  return facts;
}

/** The settings a variant can differ in, by key. */
function settings(f: Facts) {
  const name = f.model,
    steps = stepsLabel(f.steps, name);
  const entries: [string, Part | undefined][] = [
    ...f.words,
    ["model", part("Model", name, `Model ${name}`, name)],
    ...f.loras,
    ["steps", steps ? part("Steps", `${f.steps}`, steps) : undefined],
    ...f.rest,
  ];
  return new Map(entries.filter((e): e is [string, Part] => !!e[1]));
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

/** By item id, what each tile differs in from its run; prompt- or seed-only runs and lone tiles get none. */
export function differences(cells: Cell[]) {
  const lines = new Map<number, Differs>();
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
  for (const items of runs) {
    if (items.length < 2) continue;
    const key = items.map((f) => f.id).join();
    if (items[0].run?.key !== key) items[0].run = { key, differs: runDiffers(items) };
    for (const [id, differs] of items[0].run!.differs) lines.set(id, differs);
  }
  return lines;
}

function runDiffers(items: Facts[]): [number, Differs][] {
  const all = items.map((f) => settings(f));
  const keys = [...new Set(all.flatMap((s) => [...s.keys()]))];
  const varied = keys.filter(
    (k) =>
      k !== "seed" && !k.startsWith("word:") && new Set(all.map((s) => s.get(k)?.text)).size > 1,
  );
  if (!varied.length) return [];
  return items.flatMap((f, i): [number, Differs][] => {
    const own = [...all[i]].filter(([k]) => varied.includes(k));
    if (!own.length) return [];
    // How many of the other tiles share each value.
    const shared = own.map(
      ([k, p]) => all.filter((s, j) => j !== i && s.get(k)?.text === p.text).length,
    );
    const parts = own.map(([, p]) => p);
    return [[f.id, { parts, badge: badgeOf(parts, shared) }]];
  });
}

/** The line under a desktop tile, each difference as its value ("Kromoss · detail 0.8 · CFG 4"). */
export const lineOf = (parts: Part[]) => parts.map((p) => p.short).join(" · ");

/** Characters a phone badge holds before it truncates. */
const BADGE = 22;

/**
 * A phone tile's one badge: its differences that the fewest other tiles share, in their short form,
 * as many as fit (the first alone truncating), written in the line's order.
 */
function badgeOf(parts: Part[], shared: number[]) {
  const rarest = parts.map((_, i) => i).sort((a, b) => shared[a] - shared[b]);
  const kept: number[] = [];
  for (const i of rarest) {
    const next = [...kept, i].sort((a, b) => a - b);
    if (kept.length && next.map((n) => parts[n].short).join(" · ").length > BADGE) continue;
    kept.splice(0, kept.length, ...next);
  }
  return kept.map((n) => parts[n].short).join(" · ");
}

/** Where a fact sits among the others, by its key's kind, so labels read in a fixed order. */
const ORDER = ["word", "model", "lora", "steps", "cfg", "size", "seed"];
const rank = (key: string) => ORDER.indexOf(key.split(":")[0]);

/** "detail 0.8" as "0.8 detail"; any other setting as it is. */
function strengthFirst(p: Part): Part {
  const lora = p.label === "LoRA" && /^(.+) (\S+)$/.exec(p.value);
  if (!lora) return p;
  const short = `${lora[2]} ${lora[1]}`;
  return { ...p, text: `LoRA ${short}`, short };
}

/** Text cut short enough to name a side. */
const cut = (text: string) => (text.length > 32 ? `${text.slice(0, 31)}…` : text);

/**
 * What items set side by side differ in: the settings' labels ("Prompt", "Model", … "Seed"), each
 * item's name by its own values (its title or the words only its prompt has first, its seed only
 * where nothing else differs; "" where nothing sets it apart) and each item's differences in full.
 * A LoRA is written with its strength first, which a narrow side then never cuts off.
 */
export function contrast(items: StoreMedia[]) {
  const all = items.map(
    (m) => new Map([...settings(factsOf(m))].map(([key, p]) => [key, strengthFirst(p)])),
  );
  const keys = [...new Set(all.flatMap((s) => [...s.keys()]))];
  const varied = keys
    .filter((k) => new Set(all.map((s) => s.get(k)?.text)).size > 1)
    .sort((a, b) => rank(a) - rank(b));
  const named = varied.some((k) => k !== "seed") ? varied.filter((k) => k !== "seed") : varied;
  const labels = varied.map((k) => all.find((s) => s.has(k))!.get(k)!.label);
  const parts = all.map((s) => varied.flatMap((k) => s.get(k) ?? []));
  const names = items.map((m, i) => {
    const own = named.flatMap((k) => all[i].get(k) ?? []);
    const words = own.filter((p) => p.label === "Prompt").map((p) => p.short);
    const prompt = !words.length ? [] : [m.title || cut(words.join(", "))];
    return [...prompt, ...own.filter((p) => p.label !== "Prompt").map((p) => p.short)].join(" · ");
  });
  return { labels: [...new Set(labels)], names, parts };
}
