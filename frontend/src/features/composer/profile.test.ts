import { expect, test } from "vitest";

import type { MediaModel } from "../../queries/models";
import {
  ASPECTS,
  askedSize,
  dimensions,
  draftSize,
  isDraftSize,
  sizeOn,
  tiers,
  TIERS,
} from "./profile";

test("a clip's size reads as its shape and resolution, never pixels its model may not make", () => {
  for (const { name, pixels } of TIERS.video)
    for (const aspect of ASPECTS.video) {
      const { w, h } = dimensions(aspect, pixels);
      expect(askedSize("video", `${w}x${h}`)).toBe(`${aspect} · ${name}`);
    }
  expect(askedSize("video", "1344x768")).toBe("16:9 · 768p");
  expect(askedSize("video", "752x1344")).toBe("9:16 · 752p");
  expect(askedSize("image", "1344x768")).toBe("1344 × 768");
});

const wh = ({ w, h }: { w: number; h: number }) => `${w}x${h}`;

test("a draft is about 1K, less where the model's own size is and more where it needs it", () => {
  for (const [caps, size] of [
    [{}, "1024x1024"],
    [{ defaultSize: "2048x2048" }, "1024x1024"],
    [{ defaultSize: "2720x1536" }, "1360x768"],
    [{ defaultSize: "768x768" }, "768x768"],
    [{ defaultSize: "2048x2048", minPixels: 2_000_000 }, "1456x1456"],
  ] as const)
    expect(wh(draftSize(caps))).toBe(size);
  for (const aspect of ASPECTS.image) {
    const { w, h } = dimensions(aspect, 1.05e6, { minPixels: 1_500_000 });
    expect(w * h).toBeGreaterThanOrEqual(1_500_000);
  }
  expect(isDraftSize(1024 * 1024)).toBe(true);
  expect(isDraftSize(1536 * 1536)).toBe(false);
});

test("a Fast model offers a draft's tier, and others start from their own size", () => {
  const names = (speed?: string) =>
    tiers("image", { defaultSize: "2048x2048", speed }).map((t) => t.name);
  expect(names("fast")).toEqual(["1K", "1.5K", "2K"]);
  expect(names("quality")).toEqual(["2K"]);
});

test("a size follows the draft to another model, at 1K only where it drafts", () => {
  const model = (id: string, speed: string) =>
    ({ id, name: id, caps: { kind: "image", speed, defaultSize: "2048x2048" } }) as MediaModel;
  const fast = model("fast", "fast"),
    named = model("klein", "fast"),
    quality = model("quality", "quality");
  // Unset, a class or a model by name takes its own; a draft on a model by name says its size.
  expect([sizeOn(fast, ""), sizeOn(named, ""), sizeOn(quality, "", true)]).toEqual(["", "", ""]);
  expect(sizeOn(named, "", true)).toBe("1024x1024");
  // A chosen shape stays.
  expect(sizeOn(fast, "2720x1536")).toBe("1360x768");
  expect(sizeOn(quality, "1360x768")).toBe("2736x1536");
  expect(sizeOn(quality, "1024x1024")).toBe("");
});
