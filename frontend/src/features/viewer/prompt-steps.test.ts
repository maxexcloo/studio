import { expect, test } from "vitest";

import { promptSteps } from "./prompt-steps";

test("a step names who made it and which words it changed", () => {
  const steps = promptSteps([
    { step: "typed", prompt: "a fox" },
    { step: "enhanced", model: "w-1", modelName: "Writer", prompt: "a red fox" },
    { step: "negative", modelName: "Writer", prompt: "a red fox", negative: "blur" },
    { step: "sent", modelName: "Flux 2", prompt: "a red fox", negative: "blur" },
  ]);
  expect(steps.map((s) => s.name)).toEqual([
    "Typed",
    "Enhanced · Writer",
    "Negative Written · Writer",
    "Sent · Flux 2",
  ]);
  expect(steps.map((s) => [s.prompt, s.negative])).toEqual([
    [true, false],
    [true, false],
    [false, true],
    [false, false],
  ]);
  expect(steps[1]!.before.prompt).toBe("a fox");
  expect(steps.map((s) => s.anew)).toEqual([true, false, false, false]);
});

test("a step without a model's name never shows its ID", () => {
  expect(promptSteps([{ step: "enhanced", model: "vendor/id" }])[0]!.name).toBe("Enhanced");
});

test("a chat's picture shows its idea between the request and the prompt", () => {
  const steps = promptSteps([
    { step: "chat", modelName: "Talker", prompt: "people at work" },
    { step: "idea", modelName: "Writer", prompt: "a welder mends a hull" },
    { step: "written", modelName: "Writer", prompt: "A welder kneels by a hull." },
  ]);
  expect(steps.map((s) => s.name)).toEqual(["Chat · Talker", "Idea · Writer", "Written · Writer"]);
  expect(steps.map((s) => s.anew)).toEqual([true, true, true]);
});
