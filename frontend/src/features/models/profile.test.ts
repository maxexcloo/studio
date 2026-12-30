import { expect, test } from "vitest";

import sizing from "../../../../internal/queue/capability/testdata/sizing_golden.json";
import type { MediaModel } from "../../queries/models/models";
import {
  ASPECTS,
  askedSize,
  customSize,
  dimensions,
  draftPixels,
  draftSize,
  isDraftSize,
  leastSize,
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
    [{ defaultSize: "2048x2048", minPixels: 2_000_000 }, "1424x1424"],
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
  expect(sizeOn(quality, "1360x768")).toBe("2720x1536");
  expect(sizeOn(quality, "1024x1024")).toBe("");
});

test("a model that needs four megapixels offers and takes nothing smaller", () => {
  const caps = {
    kind: "image",
    speed: "fast",
    defaultSize: "2048x2048",
    minPixels: 2048 * 2048,
    maxPixels: 2048 * 2048,
    sizeMultiple: 32,
  };
  expect(tiers("image", caps).map((t) => t.name)).toEqual(["2K"]);
  expect(wh(draftSize(caps))).toBe("2048x2048");
  expect(wh(dimensions("2:3", 1.05e6, caps))).toBe("1664x2496");
  // Rounded down to the multiple, it is the most the model makes in that shape, so it stays.
  expect(customSize(1664, 2496, caps)).toBe("1664x2496");
  expect(customSize(832, 1248, caps)).toBe("1664x2496");
  expect(leastSize("832x1248", caps)).toBe("1664x2496");
  // Every shape offered keeps its size, so its row stays lit.
  for (const aspect of ASPECTS.image) {
    const size = wh(dimensions(aspect, 4.2e6, caps));
    expect(leastSize(size, caps)).toBe(size);
  }
  expect(leastSize("", caps)).toBe("");
  expect(leastSize("832x1248", {})).toBe("832x1248");
});

test("a Fast model's minimum between two tiers is its first tier, which its draft is", () => {
  const caps = { speed: "fast", defaultSize: "2048x2048", minPixels: 1_500_000 };
  const [first] = tiers("image", caps);
  expect(first!.name).toBe("1.5K");
  expect(wh(dimensions("1:1", first!.pixels, caps))).toBe(wh(draftSize(caps)));
});

// The server makes the same sizes: internal/queue/capability's TestSizingMatchesTheComposers reads these cases.
test.each(sizing as SizingCase[])("$op $aspect$size is $want, as the server's", (c) => {
  const caps = c.caps ?? {};
  const made = {
    fit: () => wh(dimensions(c.aspect!, c.pixels!, caps)),
    draft: () => wh(c.aspect ? dimensions(c.aspect, draftPixels(caps), caps) : draftSize(caps)),
    least: () => leastSize(c.size!, caps),
    custom: () => customSize(...(c.size!.split("x").map(Number) as [number, number]), caps),
  }[c.op]();
  expect(made).toBe(c.want);
});

type SizingCase = {
  op: "custom" | "draft" | "fit" | "least";
  caps?: Parameters<typeof draftSize>[0];
  aspect?: string;
  pixels?: number;
  size?: string;
  want: string;
};
