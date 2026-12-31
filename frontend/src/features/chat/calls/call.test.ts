import { describe, expect, it } from "vitest";

import { askedBy, callInputs, withInputs } from "./call";

it("reads the question a call asked, and nothing of other calls", () => {
  expect(askedBy("ask", '{"question":" Which heron? ","choices":["Grey","White"]}')).toBe(
    "Which heron?",
  );
  expect(askedBy("ask", "{")).toBe("");
  expect(askedBy("plan", '{"question":"Which heron?"}')).toBe("");
});

describe("withInputs", () => {
  it("writes back only what changed, in the tool's own arguments", () => {
    const json = JSON.stringify({
      prompt: "A heron",
      models: ["a", "b"],
      count: 2,
      size: "512x512",
    });
    const before = callInputs("generate", json)!;
    expect(before).toMatchObject({ prompts: ["A heron"], model: "a", count: 2, items: [] });
    const after = { ...before, prompts: ["A heron at dusk"], aspect: "16:9" };
    expect(withInputs("generate", json, before, after)).toEqual({
      prompts: ["A heron at dusk"],
      models: ["a", "b"],
      count: 2,
      aspect: "16:9",
    });
  });

  it("puts an edit's new words in place of its template", () => {
    const json = JSON.stringify({ id: 7, template: "night" });
    const before = callInputs("edit", json)!;
    expect(before).toMatchObject({ prompts: [], items: [7] });
    expect(withInputs("edit", json, before, { ...before, prompts: ["Make it snow"] })).toEqual({
      id: 7,
      change: "Make it snow",
    });
  });

  it("reads a generate call's singular model and replaces it with models on edit", () => {
    const json = JSON.stringify({ prompt: "A heron", model: "a" });
    const before = callInputs("generate", json)!;
    expect(before.model).toBe("a");
    expect(withInputs("generate", json, before, { ...before, model: "b" })).toEqual({
      prompt: "A heron",
      models: ["b"],
    });
  });

  it("puts a model picked in place of a call's recipe", () => {
    const json = JSON.stringify({ prompt: "A heron", recipe: "Ink", recipe_closest: true });
    const before = callInputs("generate", json)!;
    expect(before).toMatchObject({ recipe: "Ink", model: "" });
    expect(withInputs("generate", json, before, { ...before, model: "b" })).toEqual({
      prompt: "A heron",
      models: ["b"],
    });
  });

  it("keeps a recipe's LoRAs on a model picked", () => {
    const json = JSON.stringify({ prompt: "A heron", recipe: "Ink", recipe_loras_only: true });
    const before = callInputs("generate", json)!;
    expect(withInputs("generate", json, before, { ...before, model: "b" })).toEqual({
      prompt: "A heron",
      recipe: "Ink",
      recipe_loras_only: true,
      models: ["b"],
    });
  });

  it("names no model once Default is chosen", () => {
    const json = JSON.stringify({ prompt: "A heron", models: ["a"] });
    const before = callInputs("generate", json)!;
    expect(withInputs("generate", json, before, { ...before, model: "" })).toEqual({
      prompt: "A heron",
    });
  });

  it("reads a call that names saved voices as audio, keeping them as it changes", () => {
    const json = JSON.stringify({ prompt: "Good morning", voices: ["Mara"] });
    const before = callInputs("generate", json)!;
    expect(before).toMatchObject({ kind: "audio", voices: ["Mara"] });
    expect(withInputs("generate", json, before, { ...before, model: "b" })).toMatchObject({
      models: ["b"],
      voices: ["Mara"],
    });
  });

  it("reads an audio call's voices and settings, and keeps each transcript with its voice", () => {
    const json = JSON.stringify({
      kind: "audio",
      prompt: "Good morning",
      references: [4, 5],
      transcripts: ["Hello", "Goodbye"],
      settings: { voice: "Ash", instructions: "Calm", seconds: 6 },
    });
    const before = callInputs("generate", json)!;
    expect(before).toMatchObject({
      kind: "audio",
      items: [4, 5],
      transcripts: ["Hello", "Goodbye"],
      voice: "Ash",
      instructions: "Calm",
      seconds: 6,
    });
    expect(withInputs("generate", json, before, { ...before, items: [5] })).toMatchObject({
      references: [5],
      transcripts: ["Goodbye"],
    });
  });
});
