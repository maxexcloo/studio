import { expect, test } from "vitest";

import { askedFor, finished, stepped } from "./prompt-steps";

const draft = { prompt: "a fox", negative: "" };

test("a first change starts from the words typed", () => {
  expect(stepped(draft, { step: "enhanced", model: "writer" }, { prompt: "a red fox" })).toEqual([
    { step: "typed", prompt: "a fox", negative: "" },
    { step: "enhanced", model: "writer", prompt: "a red fox", negative: "" },
  ]);
});

test("words changed by hand between two steps are a step of their own", () => {
  const history = stepped(draft, { step: "enhanced" }, { prompt: "a red fox" });
  const next = stepped(
    { prompt: "a red fox at dusk", negative: "", history },
    { step: "changed", detail: "snow" },
    { prompt: "a red fox at dusk in snow" },
  );
  expect(next.map((s) => s.step)).toEqual(["typed", "enhanced", "edited", "changed"]);
  expect(next[2]!.prompt).toBe("a red fox at dusk");
});

test("an item's prompt starts as what was asked for, and one without a prompt starts nowhere", () => {
  expect(askedFor(" a fox ", "blur")).toEqual([
    { step: "asked", prompt: "a fox", negative: "blur" },
  ]);
  expect(askedFor("  ")).toBeUndefined();
  expect(stepped({ prompt: "", negative: "" }, { step: "written" }, { prompt: "a fox" })).toEqual([
    { step: "written", prompt: "a fox", negative: "" },
  ]);
});

test("a long history keeps where it began and its newest steps", () => {
  let history = askedFor("0");
  for (let i = 1; i < 40; i++)
    history = stepped(
      { prompt: String(i - 1), negative: "", history },
      { step: "changed" },
      { prompt: String(i) },
    );
  expect(history).toHaveLength(20);
  expect(history![0]!.step).toBe("asked");
  expect(history!.at(-1)!.prompt).toBe("39");
});

test("a prompt an assistant wrote is finished until it is edited", () => {
  const written = stepped({ prompt: "", negative: "" }, { step: "written" }, { prompt: "a fox" });
  expect(finished({ prompt: "a fox ", history: written })).toBe(true);
  expect(finished({ prompt: "a fox at dusk", history: written })).toBe(false);
  const from = { prompt: "a fox", negative: "", history: written };
  const changed = stepped(from, { step: "changed" }, { prompt: "a fox runs" });
  expect(finished({ prompt: "a fox runs", history: changed })).toBe(true);
  const varied = [...changed, { step: "idea" as const, prompt: "in snow" }];
  expect(
    finished({
      prompt: "a fox in snow",
      history: [...varied, { step: "varied" as const, prompt: "a fox in snow" }],
    }),
  ).toBe(true);
  const edited = stepped(
    { ...from, prompt: "a cat" },
    { step: "changed" },
    { prompt: "a cat runs" },
  );
  expect(finished({ prompt: "a cat runs", history: edited })).toBe(false);
  expect(finished({ prompt: "a fox", history: askedFor("a fox") })).toBe(false);
  expect(finished({ prompt: "a fox" })).toBe(false);
});
