import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "./fixtures/temporary.js";
import { loraRename } from "./lora-rename.js";
import {
  closeRuntimeDatabase,
  readRuntimeDocument,
  runtimeDatabase,
  writeRuntimeDocument,
} from "./persistence/runtime.ts";

const from = "loras/concept-moss-image-base-epoch-11.safetensors";
const to = "loras/concept-moss-image-sft-epoch-15.safetensors";

test("loraRename switches stacks and ratings to the new file, keeping strengths", (t) => {
  const dataDir = temporaryFolder("studio-lora-rename-");
  t.after(() => closeRuntimeDatabase(dataDir));
  writeRuntimeDocument(dataDir, "lora-stacks:a", {
    library: { ratings: { [from]: "up", other: "down" } },
  });
  writeRuntimeDocument(dataDir, "lora-stacks:b", {
    library: { ratings: { [from]: "up", [to]: "down" } },
  });
  const db = runtimeDatabase(dataDir);
  db.exec(
    "CREATE TABLE studio_user_presets (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, record TEXT NOT NULL)",
  );
  db.prepare("INSERT INTO studio_user_presets VALUES (?, ?, ?)").run(
    "p",
    "o",
    JSON.stringify({ input: { loras: [{ name: from, strength: 0.7 }] } }),
  );
  assert.deepEqual(loraRename(dataDir), {
    applied: false,
    documents: ["lora-stacks", "lora-stacks"],
    presets: 1,
  });
  assert.equal(loraRename(dataDir, { apply: true }).applied, true);
  assert.deepEqual(readRuntimeDocument(dataDir, "lora-stacks:a"), {
    library: { ratings: { [to]: "up", other: "down" } },
  });
  assert.deepEqual(readRuntimeDocument(dataDir, "lora-stacks:b"), {
    library: { ratings: { [to]: "down" } },
  });
  assert.deepEqual(JSON.parse(db.prepare("SELECT record FROM studio_user_presets").get().record), {
    input: { loras: [{ name: to, strength: 0.7 }] },
  });
  assert.deepEqual(loraRename(dataDir), { applied: false, documents: [], presets: 0 });
});
