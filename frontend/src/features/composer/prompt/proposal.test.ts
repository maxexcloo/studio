import { flush, snapshot } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });

const { draft, recreate, switchKind, updateDraft } = await import("../draft/draft");
const { applyPatch, propose, undoProposal } = await import("./proposal");
const steps = () => snapshot(draft()).history?.map((s) => s.step);

beforeEach(() => {
  updateDraft({ prompt: "", negative: "" });
  flush();
});

test("an enhanced prompt and its negative prompt are steps, which Undo takes back", () => {
  updateDraft({ prompt: "a fox" });
  flush();
  propose("a red fox", { negative: "blur", made: { step: "enhanced", model: "writer" } });
  flush();
  expect(steps()).toEqual(["typed", "enhanced", "negative"]);
  expect(snapshot(draft()).history!.at(-1)).toMatchObject({
    prompt: "a red fox",
    negative: "blur",
  });
  undoProposal();
  flush();
  expect(steps()).toBeUndefined();
  expect(draft().prompt).toBe("a fox");
});

test("emptying the prompt, or loading another over it, forgets its steps", () => {
  const change = () => {
    updateDraft({ prompt: "a fox" });
    flush();
    propose("a red fox", { made: { step: "changed" } });
    flush();
  };
  change();
  updateDraft({ prompt: "" });
  flush();
  expect(steps()).toBeUndefined();
  change();
  propose("a boat", { summary: "From Recent" });
  flush();
  expect(steps()).toBeUndefined();
});

test("a suggested prompt keeps the steps from its idea", () => {
  propose("a fox in deep snow", {
    history: [
      { step: "idea", prompt: "a fox in snow", detail: "Kept 4 of 12 ideas" },
      { step: "written", prompt: "a fox in deep snow" },
    ],
  });
  flush();
  expect(steps()).toEqual(["idea", "written"]);
});

test("a recreated item's prompt starts from what was asked for", () => {
  recreate({ id: 1, kind: "image", model: "m", prompt: "a leaf", settings: {} } as never);
  flush();
  expect(steps()).toEqual(["asked"]);
});

test("a template's shape, seed and sampler go back with its prompt, and nothing changed since", () => {
  const before = { prompt: "a fox", negative: "text", size: "1024x1024", aspect: "1:1" };
  updateDraft({ ...before, seed: "5", sampler: "euler", loras: [] });
  flush();
  const patch = { prompt: "a fox poster", negative_prompt: "blur", seed: 9, sampler: "dpm" };
  applyPatch({ patch, size: "1080x1920" }, { made: { step: "changed" } });
  flush();
  expect(draft()).toMatchObject({ size: "1080x1920", aspect: "9:16", seed: "9", sampler: "dpm" });
  const loras = [{ name: "ink", strength: 1, enabled: true }];
  updateDraft({ loras });
  flush();
  applyPatch({ patch: { seed: "18446744073709551615" } });
  flush();
  expect(draft().seed).toBe("18446744073709551615");
  updateDraft({ seed: "9" });
  flush();
  undoProposal();
  flush();
  expect(draft()).toMatchObject({ ...before, seed: "5", sampler: "euler", loras });
});

test("a template's named shape goes back too, on the output it changed", () => {
  updateDraft({ prompt: "a fox", size: "1024x1024", aspect: "1:1" });
  flush();
  applyPatch({ patch: { prompt: "a wide fox" }, aspect: "16:9" });
  flush();
  expect(draft()).toMatchObject({ size: "", aspect: "16:9" });
  switchKind("video");
  updateDraft({ prompt: "a boat" });
  flush();
  undoProposal();
  flush();
  expect(draft().prompt).toBe("a boat");
  switchKind("image");
  flush();
  expect(draft()).toMatchObject({ prompt: "a fox", size: "1024x1024", aspect: "1:1" });
});
