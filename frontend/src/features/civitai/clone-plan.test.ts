import { expect, test, vi } from "vitest";

import type { CivitaiUsedResource, LibraryEntry } from "../../api/types.gen";
import type { MediaModel } from "../../queries/models/models";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem() {},
  removeItem() {},
});
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });

const { cloneLoras, cloneRequest, recast } = await import("./clone-plan");

const used = (ref: string, type: string, name: string, libraryId?: string) =>
  ({
    ref,
    type,
    name,
    libraryId,
    versionId: Number(ref),
    modelId: 1,
    baseModel: "SDXL 1.0",
  }) as CivitaiUsedResource;
const model = {
  id: "moss",
  name: "Moss",
  cloud: false,
  caps: { kind: "image", loras: true, negative: true, references: 1, sizeMultiple: 16 },
} as MediaModel;
const made = {
  prompt: "a heron <lora:ink:0.8>",
  negative: "blurry",
  steps: "20",
  guidance: "5",
  seed: "7",
  resources: [
    { versionId: 1, type: "checkpoint" },
    { versionId: 70, weight: 0.8 },
    { versionId: 71 },
  ],
};
const loras = cloneLoras(
  made,
  [
    used("1", "Checkpoint", "Inkpunk"),
    used("70", "LORA", "Ink", "ink"),
    used("71", "LORA", "Wash"),
  ],
  [{ id: "ink", name: "Ink", installed: true } as LibraryEntry],
);

test("a clone matches its LoRAs to those installed and names the versions to install", () => {
  expect(loras.map((l) => [l.name, l.installed, l.version, l.strength])).toEqual([
    ["Ink", "ink", 70, 0.8],
    ["Wash", undefined, 71, 1],
  ]);
});

test("a clone keeps steps and guidance only on the model that made it, and takes a character's picture", () => {
  const item = { width: 512, height: 768, generation: made };
  const same = cloneRequest(item, model, loras, true);
  expect(same).toMatchObject({
    prompt: "a heron",
    negative: "blurry",
    seed: 7,
    steps: 20,
    guidance: 5,
    loras: [{ name: "ink", strength: 0.8 }],
  });
  const seedOf = (seed: string) =>
    cloneRequest({ ...item, generation: { ...made, seed } }, model, loras, true).seed;
  expect(seedOf("18446744073709551615")).toBe("18446744073709551615");
  expect(["18446744073709551616", "-1", "random"].map(seedOf)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  const [w = 0, h = 0] = same.size!.split("x").map(Number);
  expect(w / h).toBeCloseTo(2 / 3, 1);
  const other = cloneRequest(item, model, loras, false, {
    id: 1,
    name: "Mara",
    appearance: "a tall woman",
    face: 4,
    body: 5,
  });
  expect(other).toMatchObject({
    prompt: "a tall woman\n\na heron",
    references: [{ id: 4, role: "reference" }],
  });
  expect(other).not.toHaveProperty("steps");
});

test("a character takes the subject's place in the prompt, or the clone doesn't start", async () => {
  const mara = { id: 1, name: "Mara", appearance: "a tall woman" };
  const asked: { change: string; prompt: string }[] = [];
  let patch: object = { prompt: "a tall woman wading" };
  vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
    asked.push(JSON.parse(init.body as string));
    return Promise.resolve(Response.json({ patch }));
  });
  expect(await recast(mara, "a heron wading", "moss", "writer")).toBe("a tall woman wading");
  expect(asked[0]?.prompt).toBe("a heron wading");
  expect(asked[0]?.change).toContain("a tall woman");
  patch = {};
  await expect(recast(mara, "a heron wading", "moss", "writer")).rejects.toThrow("Mara");
});
