import { describe, expect, it } from "vitest";

import type { DreamCard, StoreMedia } from "../../../api/types.gen";
import {
  axisOf,
  captionOf,
  hasSides,
  headingOf,
  idsOf,
  lorasOf,
  picturesOf,
  sideLabels,
  sideOf,
} from "./card";

const modelName = (id: string) => ({ fern: "Fern", moss: "Moss" })[id] ?? "";
const loraTitle = (id: string) => ({ glow: "Soft Glow", ink: "Ink Wash" })[id];
const clip = (id: number, patch: Partial<StoreMedia> = {}) =>
  ({
    id,
    kind: "video",
    model: "fern",
    prompt: "A gull lands on a rail.",
    title: "A gull on a rail",
    duration: 5,
    createdAt: 1,
    settings: {},
    loraNames: null,
    ...patch,
  }) as StoreMedia;
const card = (labels: (string | undefined)[], media: StoreMedia[], patch = {}) =>
  ({
    id: 1,
    kind: "video",
    source: "love",
    inputs: {},
    prompt: "A gull lands on a rail.",
    reason: "Growing a clip you liked: another seed and a longer take",
    createdAt: 1,
    jobs: media.map((m, i) => ({ id: i, label: labels[i], model: m.model, media: [m] })),
    ...patch,
  }) as unknown as DreamCard;
const lines = (c: DreamCard, m: StoreMedia) =>
  [headingOf, captionOf, lorasOf].map((of) => of(c, modelName, loraTitle, m, true));

describe("cards of several clips", () => {
  it("lead with what sets each apart, then why, then what it was made with", () => {
    const media = [
      clip(1, { settings: { loras: [{ name: "glow", strength: 0.7 }] } }),
      clip(2, { duration: 8 }),
    ];
    const love = card(["Another Seed", "Longer Take · 8s"], media);
    expect(lines(love, media[0]!)).toEqual([
      "Another Seed",
      love.reason,
      "Fern · 0:05 · 0.7 Soft Glow",
    ]);
    expect(lines(love, media[1]!)).toEqual(["Longer Take · 8s", love.reason, "Fern"]);
    expect(axisOf(love)).toBe("Take");
  });

  it("name a comparison's side and its LoRAs once", () => {
    const media = [clip(1, { settings: { loras: [{ name: "ink", strength: 1 }] } }), clip(2)];
    const reason = "Seeing what Ink Wash adds to a clip you liked";
    const compared = card(["With ink", "Without ink"], media, { axis: "lora", reason });
    expect(sideOf(compared, media[0]!, modelName, loraTitle)).toBe("With Ink Wash");
    expect(lines(compared, media[0]!)).toEqual(["With Ink Wash", reason, "Fern · 0:05"]);
    expect(lines(compared, media[1]!)[0]).toBe("Without Ink Wash");
    expect(axisOf(compared)).toBe("LoRA");
  });

  it("compare models by name, with the rest under why", () => {
    const media = [clip(1), clip(2, { model: "moss" })];
    const compared = card([], media, { axis: "model", reason: "Comparing models" });
    expect(lines(compared, media[1]!)).toEqual(["Moss", "Comparing models", "0:05"]);
  });

  it("number the takes older cards left unlabelled, and never read alike", () => {
    const media = [clip(1), clip(2)];
    expect(sideLabels(card([], media), modelName, loraTitle)).toEqual(["Take 1", "Take 2"]);
    expect(
      sideLabels(card(["Guidance 4", "Guidance 4"], media, { axis: "cfg" }), modelName, loraTitle),
    ).toEqual(["Guidance 4", "Guidance 4 (2)"]);
  });

  it("say their model and length where a card has no reason", () => {
    const media = [clip(1), clip(2)];
    const love = card(["Another Seed", "New Take"], media, { reason: "" });
    expect(lines(love, media[1]!)).toEqual(["New Take", "Fern · 0:05", ""]);
  });
});

it("a card of one clip, or of several pictures, keeps its title", () => {
  const one = clip(1);
  expect(headingOf(card(["Another Seed"], [one]), modelName, loraTitle, one)).toBe(one.title);
  const pictures = [1, 2].map((id) => clip(id, { kind: "image", duration: 0 }));
  const set = card(["Another Seed", "New Take"], pictures, { kind: "image" });
  expect(hasSides(set)).toBe(false);
  expect(headingOf(set, modelName, loraTitle, pictures[1])).toBe(one.title);
  expect(captionOf(set, modelName, loraTitle, pictures[1], true)).toMatch(/^2 of 2 · New Take · /);
});

describe("what a viewer over a card pages through", () => {
  const picture = (id: number) => clip(id, { kind: "image", duration: 0 });

  it("is a comparison's sides in the card's order, those judged among them", () => {
    const compared = card(["With grain", "With ink"], [picture(9), picture(4)], { axis: "lora" });
    expect(idsOf(compared)).toEqual([9, 4]);
  });

  it("is a character's pictures as the card shows them, once each and without those still to make", () => {
    const made = [picture(3), picture(1), picture(2)];
    const character = { id: 0, name: "Mara", appearance: "", face: 1, body: 2, angle: 1, scene: 3 };
    const person = card([], made, { character, kind: "image", source: "character" });
    expect(picturesOf(person).map((p) => p.label)).toEqual([
      "Face",
      "Full Body",
      "Three-Quarter",
      "Scene",
    ]);
    expect(idsOf(person)).toEqual([1, 2, 3]);
  });

  it("is a lone result by itself", () => {
    expect(idsOf(card([], [picture(5)]))).toEqual([5]);
  });
});
