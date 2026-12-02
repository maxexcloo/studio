import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { writeJsonFile } from "./json-store.js";
import { peopleOnly } from "./people-only.js";
import {
  closeRuntimeDatabase,
  readRuntimeDocument,
  runtimeDatabase,
  writeRuntimeDocument,
} from "./persistence/runtime.ts";

test("peopleOnly keeps each character's name, looks and images and drops the other cards, once", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-people-only-"));
  t.after(() => {
    closeRuntimeDatabase(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const person = {
    id: "chr-1",
    name: "Momo",
    description: "black bob",
    referenceIds: ["a", "b"],
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-02T00:00:00.000Z",
  };
  writeRuntimeDocument(dataDir, "characters:alice", {
    characters: [
      { ...person, sheet: { jobId: "s", panels: [] }, views: { portrait: "a" }, job: "Chef" },
      { ...person, id: "chr-2", referenceIds: [], portrait: { jobId: "p" } },
    ],
  });
  writeRuntimeDocument(dataDir, "outfits:alice", { outfits: [] });
  writeRuntimeDocument(dataDir, "scenes:alice", { scenes: [] });
  writeRuntimeDocument(dataDir, "card-inbox:alice", { x: "accept" });
  writeRuntimeDocument(dataDir, "face-check", { pass: {} });
  writeRuntimeDocument(dataDir, "inbox:alice", {
    proposals: [
      { id: "r", kind: "rule" },
      { id: "c", kind: "card" },
    ],
    accepted: [
      { id: "a", undo: { projectId: "p" } },
      { id: "b", undo: { card: {} } },
    ],
    snoozed: [{ key: "rule:x" }, { key: "card:characters:momo" }],
    declined: [{ proposal: { kind: "card" } }],
    reasons: [],
    autoSaved: ["card:outfits:coat"],
  });
  writeRuntimeDocument(dataDir, "projects:alice", {
    chats: {},
    projects: [
      { id: "p1", cards: { characters: "chr-1", outfits: "out-1" } },
      { id: "p2", cards: { scenes: "scn-1" } },
      { id: "p3" },
    ],
  });
  runtimeDatabase(dataDir)
    .prepare("INSERT INTO studio_gallery (key, value) VALUES (?, ?)")
    .run(
      "item",
      JSON.stringify({
        id: "item",
        cardSuggestions: {},
        dream: { state: "kept", cardContext: {} },
      }),
    );
  fs.mkdirSync(path.join(dataDir, "face-check", "run"), { recursive: true });
  const defaultsFile = path.join(dataDir, "history", "prompt-instructions", "defaults.json");
  writeJsonFile(defaultsFile, {
    at: "now",
    instructions: { "improve-card": { text: "x" }, "describe-card": { text: "y" } },
  });

  const plan = peopleOnly(dataDir);
  assert.deepEqual(plan, {
    applied: false,
    people: { kept: 1, dropped: 1, trimmed: 2 },
    documents: ["outfits:alice", "scenes:alice", "card-inbox:alice", "face-check"],
    inboxes: ["inbox:alice"],
    projects: ["p1", "p2"],
    results: 1,
    faceCheckFolder: true,
    instructions: ["improve-card"],
  });
  assert.equal(readRuntimeDocument(dataDir, "outfits:alice") !== undefined, true);

  assert.equal(peopleOnly(dataDir, { apply: true }).applied, true);
  assert.deepEqual(readRuntimeDocument(dataDir, "characters:alice"), { characters: [person] });
  for (const name of ["outfits:alice", "scenes:alice", "card-inbox:alice", "face-check"])
    assert.equal(readRuntimeDocument(dataDir, name), undefined);
  assert.deepEqual(readRuntimeDocument(dataDir, "inbox:alice"), {
    proposals: [{ id: "r", kind: "rule" }],
    accepted: [{ id: "a", undo: { projectId: "p" } }],
    snoozed: [{ key: "rule:x" }],
    declined: [],
    reasons: [],
  });
  assert.deepEqual(readRuntimeDocument(dataDir, "projects:alice").projects, [
    { id: "p1", cards: { characters: "chr-1" } },
    { id: "p2" },
    { id: "p3" },
  ]);
  const [row] = runtimeDatabase(dataDir).prepare("SELECT value FROM studio_gallery").all();
  assert.deepEqual(JSON.parse(row.value), { id: "item", dream: { state: "kept" } });
  assert.equal(fs.existsSync(path.join(dataDir, "face-check")), false);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(defaultsFile, "utf8")).instructions), [
    "describe-card",
  ]);

  assert.deepEqual(peopleOnly(dataDir), {
    applied: false,
    people: { kept: 1, dropped: 0, trimmed: 0 },
    documents: [],
    inboxes: [],
    projects: [],
    results: 0,
    faceCheckFolder: false,
    instructions: [],
  });
});
