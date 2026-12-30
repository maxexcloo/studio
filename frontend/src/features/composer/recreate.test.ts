import { flush } from "solid-js";
import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });

const { addVoices, composer, draft, recreate, switchKind, updateDraft } = await import("./draft");

test("Recreate in Composer brings back a transparent background", () => {
  const picture = { id: 1, kind: "image", model: "m", prompt: "a leaf" };
  recreate({ ...picture, settings: { background: "transparent" } } as never);
  flush();
  expect(draft().transparent).toBe(true);
  recreate({ ...picture, settings: {} } as never);
  flush();
  expect(draft().transparent).toBe(false);
});

test("Recreate in Composer brings back who the item shows, until its prompt goes", () => {
  recreate({
    id: 1,
    kind: "image",
    model: "m",
    prompt: "a",
    characters: [7],
    settings: {},
  } as never);
  flush();
  updateDraft({ prompt: "a leaf" });
  flush();
  expect(draft().characters.map((c) => c.id)).toEqual([7]);
  updateDraft({ prompt: "" });
  flush();
  expect(draft().characters).toEqual([]);
});

test("Recreate in Composer brings back the voices audio was cloned from, with their words", () => {
  recreate({
    id: 2,
    kind: "audio",
    model: "m",
    prompt: "new words",
    settings: { references: [{ id: 31, role: "reference", text: "G'day." }] },
  } as never);
  flush();
  expect(draft().voices).toEqual([31]);
  expect(draft().transcripts).toEqual({ 31: "G'day." });
  expect(draft().references).toEqual([]);
});

test("a voice takes the words it was made from, keeps those written, and goes with them", () => {
  switchKind("audio");
  flush();
  addVoices([{ id: 41, prompt: "Made here." }], []);
  flush();
  addVoices([{ id: 42, prompt: "" }]);
  flush();
  expect(draft().voices).toEqual([41, 42]);
  expect(draft().transcripts).toEqual({ 41: "Made here." });
  updateDraft({ transcripts: { ...draft().transcripts, 41: "Corrected." } });
  flush();
  addVoices([{ id: 41, prompt: "Made here." }]);
  flush();
  expect(draft().transcripts).toEqual({ 41: "Corrected." });
  // Another output, or another model, leaves them waiting.
  switchKind("image");
  flush();
  updateDraft({ model: "other" }, "audio");
  flush();
  expect(composer.audio.voices).toEqual([41, 42]);
  updateDraft({ voices: [42] }, "audio");
  flush();
  expect(composer.audio.transcripts).toEqual({});
});
