import { expect, test } from "vitest";

import type { CapabilitySet } from "../../../api/types.gen";
import type { MediaModel } from "../../../queries/models/models";
import { lengths, takesBoth } from "../../models/profile";
import type { Draft } from "./draft";
import { request } from "./request";

const draft: Draft = {
  prompt: "  a gum tree  ",
  negative: " blurry ",
  model: "",
  aspect: "1:1",
  size: "1024x1024",
  count: 0,
  seconds: 5,
  steps: 20,
  guidance: 4,
  seed: "7",
  sampler: "euler",
  scheduler: "beta_57",
  rebalance: "detail",
  strength: 0.6,
  feather: 8,
  quality: "high",
  resolution: "1080p",
  sound: false,
  transparent: true,
  loras: [
    { name: "glow", strength: 0.8, enabled: true, triggers: ["ohwx"] },
    { name: "off", strength: 1, enabled: false },
  ],
  references: [11, 12, 13],
  characters: [],
  pictures: [],
  clips: [],
  muted: [],
  sounds: [],
  song: [],
  voices: [],
  transcripts: {},
  mask: "mask-1",
  compare: null,
  upscale: true,
  upscaleModel: "sharp",
  upscaleSize: "2048",
  upscaleStrength: 0.65,
  videoMode: "frames",
  enhance: "improve:tidy",
};

const model = (caps: CapabilitySet, more: Partial<MediaModel> = {}): MediaModel => ({
  id: "m",
  name: "M",
  state: "resident",
  cloud: false,
  family: "",
  caps,
  ...more,
});

// Each optional capability, with the request fields it lets through.
const switches: [Partial<CapabilitySet>, string[]][] = [
  [{ negative: true }, ["negative"]],
  [{ loras: true }, ["loras"]],
  [{ fixedSteps: 4 }, []],
  [{ samplers: ["euler"] }, ["sampler"]],
  [{ schedulers: ["normal", "beta_57"] }, ["scheduler"]],
  [{ rebalance: [false, true, "detail"] }, ["rebalance"]],
  [{ transparent: true }, ["background"]],
  [{ inpaint: true }, ["mask"]],
  [{ strength: true }, ["strength"]],
  [{ inpaint: true, feather: true }, ["mask", "feather"]],
];

test("a Radiance image request sends each setting only when the model takes it, in every combination", () => {
  for (let mask = 0; mask < 1 << switches.length; mask++) {
    const on = switches.filter((_, i) => mask & (1 << i));
    const caps = Object.assign({ kind: "image", edit: true, references: 2 }, ...on.map(([c]) => c));
    const sent = request(draft, model(caps), 4, 0);
    const expected = new Set([
      "prompt",
      "count",
      "size",
      "guidance",
      "seed",
      "references",
      "upscaleAfter",
      "upscaleModel",
      "upscaleSize",
      "upscaleStrength",
      "enhance",
      ...on.flatMap(([, fields]) => fields),
      ...(caps.fixedSteps ? [] : ["steps"]),
    ]);
    expect(new Set(Object.keys(sent)), JSON.stringify(caps)).toEqual(expected);
  }
  const full = model({
    kind: "image",
    edit: true,
    references: 2,
    negative: true,
    loras: true,
    samplers: ["euler"],
    transparent: true,
    inpaint: true,
  });
  // A number would round a seed this long.
  for (const seed of ["9007199254740993", "18446744073709551615"])
    expect(request({ ...draft, seed }, full, 4, 0).seed).toBe(seed);
  expect(request(draft, full, 4, 0)).toEqual({
    prompt: "a gum tree",
    negative: "blurry",
    count: 4,
    size: "1024x1024",
    steps: 20,
    guidance: 4,
    seed: 7,
    sampler: "euler",
    background: "transparent",
    loras: [{ name: "glow", strength: 0.8, triggers: ["ohwx"] }],
    references: [
      { id: 11, role: "reference" },
      { id: 12, role: "reference" },
    ],
    mask: "mask-1",
    upscaleAfter: true,
    upscaleModel: "sharp",
    upscaleSize: "2048",
    upscaleStrength: 0.65,
    enhance: "improve:tidy",
  });
  expect(request({ ...draft, upscale: false }, full, 4, 0)).not.toHaveProperty("upscaleModel");
});

test("a video request sends its length and frames but no count or upscale", () => {
  const video = model({ kind: "video", startFrame: true, endFrame: true });
  expect(request(draft, video, 4, 5)).toEqual({
    prompt: "a gum tree",
    size: "1024x1024",
    steps: 20,
    guidance: 4,
    seed: 7,
    seconds: 5,
    references: [
      { id: 11, role: "start" },
      { id: 12, role: "end" },
    ],
    enhance: "improve:tidy",
  });
});

test("an End Frame with no Start Frame is sent alone", () => {
  const video = model({ kind: "video", startFrame: true, endFrame: true });
  expect(request({ ...draft, references: [0, 12] }, video, 1, 5).references).toEqual([
    { id: 12, role: "end" },
  ]);
});

test("a video model with keyframesWithRefs sends frames and reference media together and offers long lengths", () => {
  const h3 = model({
    kind: "video",
    startFrame: true,
    endFrame: true,
    keyframesWithRefs: true,
    videoReferences: 2,
    videoClips: 1,
    videoSounds: 1,
    song: true,
    length: { minFrames: 124, maxFrames: 345, maxLongFrames: 1450, frameStep: 17, fps: 24 },
  });
  expect(takesBoth(h3.caps)).toBe(false);
  expect(lengths(h3.caps).choices).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 30, 45, 60]);
  expect(
    request(
      {
        ...draft,
        references: [11, 12],
        pictures: [21, 22, 23],
        clips: [31],
        muted: [31],
        sounds: [41],
        song: [51],
      },
      h3,
      1,
      45,
    ),
  ).toMatchObject({
    seconds: 45,
    references: [
      { id: 11, role: "start" },
      { id: 12, role: "end" },
      { id: 21, role: "reference" },
      { id: 22, role: "reference" },
      { id: 31, role: "video", muted: true },
      { id: 41, role: "audio" },
      { id: 51, role: "song" },
    ],
  });
});

test("a cloud request keeps only the prompt, count, size, its own choices and references", () => {
  const image = model(
    { kind: "image", edit: true, references: 1 },
    { cloud: true, aspects: ["3:4", "1:1"], qualities: ["high"] },
  );
  expect(request(draft, image, 4, 0)).toEqual({
    prompt: "a gum tree",
    enhance: "improve:tidy",
    count: 4,
    aspect: "1:1",
    size: "1024x1024",
    quality: "high",
    references: [{ id: 11, role: "reference" }],
  });
  // A shape the model doesn't list goes as the nearest it does.
  expect(request({ ...draft, size: "912x1136" }, image, 4, 0).aspect).toBe("3:4");
  const video = model(
    { kind: "video", startFrame: true, audio: true },
    { cloud: true, resolutions: ["720p", "1080p"] },
  );
  expect(request(draft, video, 4, 5)).toEqual({
    prompt: "a gum tree",
    enhance: "improve:tidy",
    size: "1024x1024",
    resolution: "1080p",
    sound: false,
    seconds: 5,
    references: [{ id: 11, role: "start" }],
  });
});

test("an audio request carries its text, length and seed, and instructions and a voice only where the card takes them", () => {
  const audio = { ...draft, instructions: " folk ", voice: "Harbour" };
  const music = model({ kind: "audio", audioKind: "music", instructions: true, maxSeconds: 360 });
  expect(request(audio, music, 4, 0)).toEqual({
    prompt: "a gum tree",
    instructions: "folk",
    seconds: 5,
    seed: 7,
  });
  const speech = model({ kind: "audio", audioKind: "speech", voiceLibrary: true });
  expect(request(audio, speech, 4, 0)).toEqual({
    prompt: "a gum tree",
    voice: "Harbour",
    seconds: 5,
    seed: 7,
  });
});

test("an audio request sends the voices its model clones, each with what it says", () => {
  const audio = { ...draft, voices: [31, 32], transcripts: { 31: " G'day. ", 32: "Ta." } };
  const speech = (audioReferences?: number) =>
    model({ kind: "audio", audioKind: "speech", audioReferences });
  const voice = (id: number, text: string) => ({ id, role: "reference", text });
  expect(request(audio, speech(2), 1, 0).references).toEqual([
    voice(31, "G'day."),
    voice(32, "Ta."),
  ]);
  // One past the card's limit, and all of them on a model that takes none, wait in the draft.
  expect(request(audio, speech(1), 1, 0).references).toEqual([voice(31, "G'day.")]);
  expect(request(audio, speech(), 1, 0).references).toBeUndefined();
  // An audio draft never sends a picture, nor an image a voice.
  expect(request({ ...audio, voices: [] }, speech(2), 1, 0).references).toBeUndefined();
  const image = model({ kind: "image", edit: true, references: 1 });
  expect(request({ ...audio, references: [] }, image, 1, 0).references).toBeUndefined();
});

test("a song's start goes as a frame within the video, and only with a song", () => {
  const video = model({
    kind: "video",
    song: true,
    length: { fps: 24, frameStep: 8, minFrames: 9, maxFrames: 241 },
  });
  const placed = { ...draft, references: [], song: [21], guideFrame: 480 };
  expect(request(placed, video, 1, 5).guideFrame).toBe(120);
  expect(request({ ...placed, guideFrame: 48 }, video, 1, 5).guideFrame).toBe(48);
  expect(request({ ...placed, song: [] }, video, 1, 5).guideFrame).toBeUndefined();
});
