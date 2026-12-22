import { expect, test } from "vitest";

import type { StoreMedia } from "../../api/types.gen";
import { change } from "./lineage-change";

const item = (over: Partial<StoreMedia> & { settings?: StoreMedia["settings"] }) =>
  ({
    id: 2,
    loraNames: { grain: "Film Grain", glow: "Soft Glow" },
    model: "base",
    modelName: "Base",
    prompt: "a harbour at dusk",
    settings: {},
    ...over,
  }) as StoreMedia;

test("a version's note names its LoRA and reference changes after what else it changed", () => {
  const parent = item({
    id: 1,
    settings: {
      loras: [
        { name: "grain", strength: 0.6 },
        { name: "glow", strength: 1 },
      ],
    },
  });
  expect(
    change(
      item({
        action: "edit",
        prompt: "a harbour at dusk, sunset glow",
        settings: {
          loras: [{ name: "grain", strength: 0.8 }],
          references: [
            { id: 1, role: "reference" },
            { id: 9, role: "reference" },
          ],
        },
      }),
      parent,
    ),
  ).toBe("Edited: sunset glow · Film Grain 0.6 → 0.8 · Removed Soft Glow · References changed");
  // The parent as the only reference is what an edit is made from, not a change.
  expect(
    change(
      item({
        settings: {
          ...parent.settings,
          references: [{ id: 1, role: "reference" }],
          seed: 5,
        },
      }),
      parent,
    ),
  ).toBe("New seed");
  expect(
    change(
      item({
        settings: {
          loras: [...parent.settings.loras!, { name: "new", strength: 1 }],
        },
      }),
      parent,
    ),
  ).toBe("Added new");
  expect(change(item({ action: "upscale", model: "up", modelName: "Upscaler" }), parent)).toBe(
    "Upscaled on Upscaler",
  );
});
