import fs from "node:fs";

import { databaseFile, runtimeDatabase, runtimeTransaction } from "./persistence/runtime.ts";

const from = "loras/concept-moss-image-base-epoch-11.safetensors";
const to = "loras/concept-moss-image-sft-epoch-15.safetensors";

/** The value with every `from` string, as a value or an object key, renamed to `to`; a key the new name already has keeps its own. */
function renamed(value) {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map(renamed);
  if (!value || typeof value !== "object") return value;
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === from && Object.hasOwn(value, to)) continue;
    result[key === from ? to : key] = renamed(entry);
  }
  return result;
}

/**
 * The migrate-runtime step that switches every saved LoRA stack, preset, rating and other runtime
 * document naming the Moss base epoch 11 file to the publisher's SFT epoch 15 file, leaving
 * strengths and other fields as they are. The legacy `presets` document is skipped: the server
 * holds it in memory. Safe while Studio runs: each row is read and written in one turn. Plans by
 * default; `apply` writes. A second run finds nothing.
 */
export function loraRename(dataDir, { apply = false } = {}) {
  if (!fs.existsSync(databaseFile(dataDir))) return { applied: apply, documents: [], presets: 0 };
  const db = runtimeDatabase(dataDir);
  const quoted = JSON.stringify(from);
  const hasPresets = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'studio_user_presets'")
    .get();
  const documents = db
    .prepare("SELECT name, value FROM studio_documents WHERE name <> 'presets' AND instr(value, ?)")
    .all(quoted);
  const presets = hasPresets
    ? db.prepare("SELECT id, record FROM studio_user_presets WHERE instr(record, ?)").all(quoted)
    : [];
  if (apply)
    runtimeTransaction(dataDir, () => {
      const document = db.prepare("UPDATE studio_documents SET value = ? WHERE name = ?");
      for (const row of documents)
        document.run(JSON.stringify(renamed(JSON.parse(row.value))), row.name);
      for (const row of presets)
        db.prepare("UPDATE studio_user_presets SET record = ? WHERE id = ?").run(
          JSON.stringify(renamed(JSON.parse(row.record))),
          row.id,
        );
    });
  return {
    applied: apply,
    documents: documents.map(({ name }) => name.replace(/:.*/, "")),
    presets: presets.length,
  };
}
