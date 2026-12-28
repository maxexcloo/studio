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

const { draft, recreate, updateDraft } = await import("./draft");
const { propose, undoProposal } = await import("./proposal");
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

test("a recreated item's prompt starts from what was asked for", () => {
  recreate({ id: 1, kind: "image", model: "m", prompt: "a leaf", settings: {} } as never);
  flush();
  expect(steps()).toEqual(["asked"]);
});
