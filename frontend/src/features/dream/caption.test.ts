import { describe, expect, it } from "vitest";

import type { StoreMedia } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { mediaLoraNames } from "../viewer/facts";
import { mediaCaption, ownLabel, plainPrompt, sideLabel, titleOf } from "./caption";

describe("plainPrompt", () => {
  it("shows H3's description without its markup", () => {
    const prompt = [
      "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.",
      "",
      "integrated_multimodal_description: [Shot 1] Static full-body shot on the platform. The train cars pass. [Shot 2] At 00:03.000, the camera cuts to her hands.",
      "",
      "overall_soundscape: A low rumble.",
    ].join("\n");
    expect(plainPrompt(prompt)).toBe("Static full-body shot on the platform.");
  });

  it("drops speech tags and speaker IDs", () => {
    expect(
      plainPrompt("The fisherman (S1) says: <d>[English] Tide's turning.</d> He smiles."),
    ).toBe("The fisherman says: Tide's turning.");
  });

  it("keeps a plain prompt's first sentence", () => {
    expect(plainPrompt("A red fox in snow, soft light")).toBe("A red fox in snow, soft light");
    expect(plainPrompt("A red fox. In snow.")).toBe("A red fox.");
  });

  it("titles a card by its first clause", () => {
    expect(titleOf("A red fox in snow, soft light")).toBe("A red fox in snow");
    expect(titleOf("A red fox. In snow.")).toBe("A red fox");
  });
});

it("a side labelled with a model's ID has no label of its own", () => {
  const sides = [{ model: "moss-bf16" }, { model: "fern-q8" }];
  expect(ownLabel("moss-bf16", sides)).toBeUndefined();
  expect(ownLabel("Guidance 4", sides)).toBe("Guidance 4");
});

describe("sideLabel", () => {
  const name = (id: string) => ({ snap_v2: "Casual Snapshot", glow: "Soft Glow" })[id] ?? id;

  it("names a LoRA on each side, the one without it too", () => {
    expect(sideLabel("lora", "With snap_v2", name)).toBe("With Casual Snapshot");
    expect(sideLabel("lora", "Without snap_v2", name)).toBe("Without Casual Snapshot");
    expect(sideLabel("lora", "snap_v2 + glow", name)).toBe("Casual Snapshot + Soft Glow");
  });

  it("leads a strength side with its strength", () => {
    expect(sideLabel("strength", "snap_v2 0.4", name)).toBe("0.4 · Casual Snapshot");
  });

  it("keeps other labels", () => {
    expect(sideLabel("cfg", "Guidance 4", name)).toBe("Guidance 4");
  });
});

describe("card captions", () => {
  const createdAt = new Date(2026, 4, 10, 13, 20).getTime();
  const when = dateTime(createdAt);
  const loraTitle = (id: string) => ({ glow: "Soft Glow" })[id];
  const media = (patch: Partial<StoreMedia> = {}): StoreMedia =>
    ({
      id: 10,
      kind: "image",
      model: "flux-2",
      modelName: "Flux 2",
      createdAt,
      duration: 0,
      settings: {},
      loraNames: null,
      ...patch,
    }) as StoreMedia;

  it("formats model, active LoRAs, duration and time while skipping unnamed LoRA IDs", () => {
    const clip = media({
      kind: "video",
      model: "wan-2",
      duration: 8.04,
      settings: {
        loras: [
          { name: "glow", strength: 0.7 },
          { name: "raw_id.safetensors", strength: 1 },
        ],
      },
      loraNames: { "raw_id.safetensors": "raw_id.safetensors" },
    });
    expect(mediaLoraNames(clip, loraTitle)).toEqual(["Soft Glow (0.7)"]);
    expect(mediaCaption(clip, "Wan 2.2", loraTitle)).toBe(
      `Wan 2.2 · Soft Glow (0.7) · 0:08 · ${when}`,
    );
  });

  it("omits duration on images and falls back to card createdAt when media has none", () => {
    const img = media({
      createdAt: 0,
      settings: { loras: [{ name: "grain", strength: 0.5 }] },
      loraNames: { grain: "Film Grain" },
    });
    expect(mediaCaption(img, "Flux 2", loraTitle, createdAt)).toBe(
      `Flux 2 · Film Grain (0.5) · ${when}`,
    );
  });
});
