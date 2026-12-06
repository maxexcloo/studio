import type { JSONValue, StoreMedia } from "studio-web/types";
import { expect, test } from "vitest";

import { variantDifferences } from "./differences.ts";
import type { GalleryEntry } from "./galleryData.ts";

const names: Record<string, string> = {
  "fixture-image": "Moss Quality",
  "fixture-turbo": "Moss Turbo",
  "realistic-snapshot": "Realistic Snapshot",
};
const name = (_facet: string, value: string) => names[value] ?? value;

const kettle = "A chipped blue kettle on a workbench";
const media = (
  id: number,
  prompt: string,
  params: Record<string, JSONValue> = {},
  item: Partial<StoreMedia> = {},
): GalleryEntry => ({
  createdAt: 0,
  day: "",
  height: 1024,
  key: `m${id}`,
  type: "media",
  width: 1024,
  item: {
    height: 1024,
    id,
    kind: "image",
    model: "fixture-image",
    params: { seed: 7, num_inference_steps: 25, ...params },
    prompt,
    width: 1024,
    ...item,
  } as StoreMedia,
});
const snapshot = (strength: number) => ({ loras: [{ name: "realistic-snapshot", strength }] });
const lines = (entries: GalleryEntry[]) => Object.fromEntries(variantDifferences(entries, name));

test("A LoRA run names each strength and the neighbour without one", () => {
  expect(
    lines([
      media(1, kettle, snapshot(0.8)),
      media(2, kettle, { loras: ["realistic-snapshot:1.8"] }),
      media(3, ` ${kettle} `),
    ]),
  ).toEqual({ m1: "Realistic Snapshot 0.8", m2: "Realistic Snapshot 1.8", m3: "No LoRA" });
});

test("Lines list LoRAs, model, steps, CFG, size and seed in order", () => {
  expect(
    lines([
      media(1, kettle, { ...snapshot(1), guidance_scale: 4, seed: 1 }),
      media(
        2,
        kettle,
        { guidance_scale: 6, num_inference_steps: 8, seed: 2 },
        { model: "fixture-turbo", width: 768 },
      ),
    ]),
  ).toEqual({
    m1: "Realistic Snapshot 1 · Moss Quality · 25 Steps · CFG 4 · 1024 × 1024 · Seed 1",
    m2: "No LoRA · Moss Turbo · 8 Steps · CFG 6 · 768 × 1024 · Seed 2",
  });
});

test("Versions of one source form a run whatever their prompts", () => {
  expect(
    lines([
      media(1, "A red door", snapshot(0.5), { parentId: 9 }),
      media(2, "A blue door", snapshot(1), { parentId: 9 }),
    ]),
  ).toEqual({ m1: "Realistic Snapshot 0.5", m2: "Realistic Snapshot 1" });
});

test("Seed-only batches, identical settings and unrelated neighbours show nothing", () => {
  expect(
    lines([
      media(1, "A misty pine forest", { seed: 1 }),
      media(2, "A misty pine forest", { seed: 2 }),
      media(3, kettle),
      media(4, kettle),
      media(5, "A red bicycle against a brick wall", snapshot(0.8)),
      media(6, kettle, {}, { kind: "video" }),
    ]),
  ).toEqual({});
});

test("Unfinished work between related items breaks their run", () => {
  const work = { ...media(0, ""), key: "j1:0", type: "work" } as unknown as GalleryEntry;
  expect(lines([media(1, kettle, snapshot(0.8)), work, media(2, kettle)])).toEqual({});
});

// Shaped as `GET /api/media` lists them, from an imported LoRA run: two seeds per LoRA, legacy's
// trigger words before the prompt and its typed prompt kept in params.
const editorial = "A colour editorial head-and-shoulders portrait";
const listed = (
  id: number,
  seed: number,
  loras: { name: string; strength: number }[],
  prompt = editorial,
  typed = "",
): GalleryEntry => ({
  createdAt: 0,
  day: "",
  height: 1024,
  key: `m${id}`,
  type: "media",
  width: 1024,
  item: {
    caption: "",
    createdAt: 0,
    duration: 0,
    favourite: false,
    height: 1024,
    id,
    kind: "image",
    mime: "image/png",
    model: "kromafine-turbo",
    notes: "",
    origin: "legacy",
    params: {
      loras: loras.map((lora) => ({ ...lora, enabled: true })),
      num_inference_steps: 8,
      seed,
      typedPrompt: typed,
    },
    prompt,
    review: "",
    setId: "legacy:job",
    source: "generation",
    tags: [],
    title: "",
    verdict: "",
    width: 1024,
  },
});
const runNames = (_facet: string, value: string) =>
  ({
    "candid_snap_krea2_v2.safetensors": "Candid Snap",
    "grainscape_krea2.safetensors": "Grainscape",
  })[value] ?? value;

test("An imported LoRA run with trigger words names each LoRA and seed", () => {
  const candid = [{ name: "candid_snap_krea2_v2.safetensors", strength: 1 }];
  const grain = [{ name: "grainscape_krea2.safetensors", strength: 0.7 }];
  const run = [
    listed(1, 869033, candid, `candid_snap, ${editorial}`, editorial),
    listed(2, 274126, candid, `candid_snap, ${editorial}`, editorial),
    listed(3, 869033, grain),
    listed(4, 274126, grain),
    listed(5, 869033, []),
  ];
  expect(Object.fromEntries(variantDifferences(run, runNames))).toEqual({
    m1: "Candid Snap 1 · Seed 869033",
    m2: "Candid Snap 1 · Seed 274126",
    m3: "Grainscape 0.7 · Seed 869033",
    m4: "Grainscape 0.7 · Seed 274126",
    m5: "No LoRA · Seed 869033",
  });
});

test("A run whose trigger words follow the prompt groups by the typed prompt", () => {
  const candid = [{ name: "candid_snap_krea2_v2.safetensors", strength: 1 }];
  const triggers = (lora: string) => (lora === "candid_snap_krea2_v2" ? ["candid_snap"] : []);
  const run = [listed(1, 7, candid, `${editorial}, candid_snap`), listed(2, 7, [])];
  expect(Object.fromEntries(variantDifferences(run, runNames, triggers))).toEqual({
    m1: "Candid Snap 1",
    m2: "No LoRA",
  });
});

test("Runs over two prompts that interleave by date are each named", () => {
  const other = "A colour editorial portrait of an older man";
  const candid = [{ name: "candid_snap_krea2_v2.safetensors", strength: 1 }];
  const grain = [{ name: "grainscape_krea2.safetensors", strength: 0.7 }];
  const run = [
    listed(1, 1, candid),
    listed(2, 2, candid, other),
    listed(3, 1, grain),
    listed(4, 2, grain, other),
  ];
  expect(Object.fromEntries(variantDifferences(run, runNames))).toEqual({
    m1: "Candid Snap 1",
    m2: "Candid Snap 1",
    m3: "Grainscape 0.7",
    m4: "Grainscape 0.7",
  });
});
