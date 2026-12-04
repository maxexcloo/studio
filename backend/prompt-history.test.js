import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "./fixtures/temporary.ts";

// Each test file runs in its own process, so this data folder stays here.
process.env.STUDIO_DATA_DIR = temporaryFolder("studio-data-");
const { setGallery } = await import("./fixtures/gallery.ts");
const history = await import("./prompt-history.ts");
const { deleteRuntimeDocument, ownerDocumentName, readRuntimeDocument } =
  await import("./persistence/runtime.ts");
const dataDir = process.env.STUDIO_DATA_DIR;
const saved = (name) => JSON.stringify(readRuntimeDocument(dataDir, ownerDocumentName(name)));
const removeNegatives = () =>
  deleteRuntimeDocument(dataDir, ownerDocumentName("negative-prompt-history"));

test("the first list starts from the gallery's finished runs", () => {
  setGallery(
    [
      { id: "a", url: "a", status: "done", prompt: "a red fox", createdAt: "2026-01-01T00:00:00Z" },
      {
        id: "b",
        url: "b",
        status: "done",
        prompt: "A  red fox",
        createdAt: "2026-01-03T00:00:00Z",
      },
      {
        id: "d",
        url: "d",
        status: "pending",
        prompt: "still running",
        createdAt: "2026-01-05T00:00:00Z",
      },
      {
        id: "e",
        url: "e",
        status: "done",
        prompt: "a blue owl",
        createdAt: "2026-01-02T00:00:00Z",
      },
    ],
    { persist: false },
  );
  const list = history.listPrompts();
  assert.deepEqual(
    list.map((entry) => entry.text),
    ["A  red fox", "a blue owl"],
  );
  assert.equal(list[0].uses, 2, "spacing and case do not make a new prompt");
  assert.ok(saved("prompt-history").includes("a blue owl"));
});

test("account prompt histories are stored separately from each other and legacy history", () => {
  history.recordGenerationPrompts({ prompt: "account a secret", ownerId: "account-a" });
  history.recordGenerationPrompts({ prompt: "account b secret", ownerId: "account-b" });
  assert.deepEqual(
    history.listPrompts("positive", "account-a").map((entry) => entry.text),
    ["account a secret"],
  );
  assert.deepEqual(
    history.listPrompts("positive", "account-b").map((entry) => entry.text),
    ["account b secret"],
  );
  history.setPromptHistoryEnabled(false, "account-b");
  history.recordGenerationPrompts({ prompt: "a later cloud prompt", ownerId: "account-b" });
  assert.deepEqual(history.listPrompts("positive", "account-b"), []);
  assert.deepEqual(
    history.listPrompts().map((entry) => entry.text),
    ["A  red fox", "a blue owl"],
  );
});

test("using a prompt again moves it to the top instead of repeating it", () => {
  history.recordPrompt("a blue owl ");
  history.recordPrompt("a green frog");
  const list = history.listPrompts();
  assert.deepEqual(
    list.map((entry) => entry.text),
    ["a green frog", "a blue owl", "A  red fox"],
  );
  assert.equal(list[1].uses, 2);
  history.recordPrompt("   ");
  assert.equal(history.listPrompts().length, 3, "an empty prompt is not kept");
});

test("liked prompts outlive the cap; the rest keep the newest", () => {
  history.setPromptLiked("A red fox", true);
  let entries = history.listPrompts();
  const start = Date.now();
  for (let index = 0; index < history.historyLimit + 20; index += 1)
    entries = history.addPrompt(entries, `prompt ${index}`, start + index * 1000);
  assert.equal(entries.filter((entry) => !entry.liked).length, history.historyLimit);
  assert.ok(entries.some((entry) => entry.liked && entry.text === "A  red fox"));
  assert.equal(entries[0].text, `prompt ${history.historyLimit + 19}`);
});

test("forgetting spares prompts the gallery still shows", () => {
  history.forgetPrompts(["a green frog", "a blue owl"], new Set([history.promptKey("a blue owl")]));
  const texts = history.listPrompts().map((entry) => entry.text);
  assert.ok(!texts.includes("a green frog"));
  assert.ok(texts.includes("a blue owl"));
  assert.ok(!saved("prompt-history").includes("a green frog"));
});

test("clearing keeps liked prompts unless asked not to", () => {
  history.clearPromptHistory();
  assert.deepEqual(
    history.listPrompts().map((entry) => entry.text),
    ["A  red fox"],
  );
  history.clearPromptHistory({ keepLiked: false });
  assert.deepEqual(history.listPrompts(), []);
  history.resetPromptHistoryCache();
  assert.deepEqual(
    history.listPrompts(),
    [],
    "the saved file is read back, and an empty list is not re-seeded",
  );
  assert.ok(!saved("prompt-history").includes("red fox"), "cleared from the saved list too");
});

test("turned off, nothing new is kept and the recent prompts go; liked ones stay, and it survives a restart", () => {
  history.clearPromptHistory({ keepLiked: false });
  history.recordPrompt("a kept like");
  history.setPromptLiked("a kept like", true);
  history.recordPrompt("a passing thought");
  history.setPromptHistoryEnabled(false);
  assert.equal(history.promptHistoryEnabled(), false);
  assert.deepEqual(
    history.listPrompts().map((entry) => entry.text),
    ["a kept like"],
  );
  history.recordPrompt("not remembered");
  assert.deepEqual(
    history.listPrompts().map((entry) => entry.text),
    ["a kept like"],
  );
  assert.equal(
    saved("prompt-history").includes("a passing thought"),
    false,
    "gone from the saved list too",
  );

  // The saved key predates Like.
  assert.ok(saved("prompt-history").includes('"pinned":true'));
  history.resetPromptHistoryCache();
  assert.equal(history.promptHistoryEnabled(), false, "still off after a restart");
  assert.equal(history.listPrompts()[0].liked, true);
  history.setPromptHistoryEnabled(true);
  history.recordPrompt("remembered again");
  assert.deepEqual(
    history.listPrompts().map((entry) => entry.text),
    ["remembered again", "a kept like"],
  );
});

test("negative history is independent of the positive one", () => {
  setGallery(
    [
      {
        id: "normal",
        status: "done",
        prompt: "A landscape",
        negative: "Blur and noise",
        createdAt: "2026-01-01T00:00:00Z",
      },
      { id: "pending", status: "pending", negative: "Still running" },
    ],
    { persist: false },
  );
  removeNegatives();
  history.resetPromptHistoryCache();
  const positives = history.listPrompts();
  assert.deepEqual(
    history.listPrompts("negative").map((entry) => entry.text),
    ["Blur and noise"],
  );
  history.recordPrompt("Extra fingers", "negative");
  history.setPromptLiked("Extra fingers", true, "negative");
  assert.deepEqual(history.listPrompts(), positives);
  history.forgetPrompts(["Blur and noise"], new Set(), "negative");
  assert.ok(!saved("negative-prompt-history").includes("Blur and noise"));
  history.setPromptHistoryEnabled(false);
  history.recordPrompt("Do not save", "negative");
  assert.deepEqual(
    history.listPrompts("negative").map((entry) => entry.text),
    ["Extra fingers"],
  );
  history.resetPromptHistoryCache();
  assert.equal(history.promptHistoryEnabled("negative"), false);
  history.setPromptHistoryEnabled(true);
});

test("new negative history honours an existing disabled history preference", () => {
  history.setPromptHistoryEnabled(false);
  removeNegatives();
  history.resetPromptHistoryCache();
  assert.equal(history.promptHistoryEnabled("negative"), false);
  assert.deepEqual(history.listPrompts("negative"), []);
  history.recordPrompt("Not recorded", "negative");
  assert.deepEqual(history.listPrompts("negative"), []);
  history.setPromptHistoryEnabled(true);
});
