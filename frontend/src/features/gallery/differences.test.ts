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
