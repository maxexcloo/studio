import { expect, test } from "vitest";

import { comparisonDraft } from "./compareDraft";

const run = (variants: { model?: string; settings: Record<string, unknown> }[]) =>
  comparisonDraft({
    prompt: "A copper fox",
    variants: variants.map(({ model = "image-a", settings }) => ({
      kind: "image",
      model,
      settings: settings as never,
    })),
  });

test("a comparison stages along what its variants vary", () => {
  expect(
    run([
      { model: "image-a", settings: {} },
      { model: "image-b", settings: {} },
    ]).compare,
  ).toMatchObject({ axis: "model", models: ["image-a", "image-b"] });
  const loras = run([
    { settings: {} },
    { settings: { loras: [{ name: "detail", strength: 0.8 }] } },
  ]);
  expect(loras.compare).toMatchObject({
    axis: "lora",
    loras: [{ name: "detail", strengths: [0.8] }],
    without: true,
  });
  // A size only the newer run recorded is the model's default, not a choice.
  const seeds = run([{ settings: { seed: 1 } }, { settings: { seed: 2, size: "1024x1024" } }]);
  expect(seeds.compare).toMatchObject({ axis: "seed", seeds: 2 });
  expect(seeds.settings.seed).toBeUndefined();
});
