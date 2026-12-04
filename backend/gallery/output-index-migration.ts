import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { databaseFile, runtimeDatabase, runtimeTransaction } from "../persistence/runtime.ts";

type OutputRow = {
  key: string;
  id: string | null;
  ownerId: string;
  jobId: string;
  index: string | null;
};

/** Writes the output numbers older MCP links used, without changing gallery keys or media URLs. */
export function migrateGalleryOutputIndexes(dataDir: string, { apply = false } = {}) {
  const plan = (db?: DatabaseSync) => {
    const conflicts: { jobId: string; index?: number; reason: string }[] = [];
    const updates: { key: string; index: number }[] = [];
    let missing = 0;
    if (db) {
      const rows = db
        .prepare(
          `SELECT key, item_id AS id, owner_id AS ownerId, job_id AS jobId,
             value -> '$.index' AS "index"
           FROM studio_gallery
           WHERE job_id IN (
             SELECT job_id FROM studio_gallery
             WHERE job_id <> '' AND coalesce(json_type(value, '$.index'), 'null') <> 'integer'
           )
           ORDER BY owner_id, job_id, key`,
        )
        .iterate() as Iterable<OutputRow>;
      const slots = new Map<string, { count: number; missing: boolean }>();
      for (const row of rows) {
        const saved: unknown = row.index === null ? null : JSON.parse(row.index);
        const old = saved === null;
        if (old) missing++;
        // Match the suffix interpretation used when the existing result links were issued.
        const suffix = old && /-(\d+)$/.exec((row.id ?? "").slice(row.jobId.length));
        const index = old ? Number(suffix ? suffix[1] : 0) : saved;
        if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
          conflicts.push({ jobId: row.jobId, reason: "Invalid output index" });
          continue;
        }
        const key = JSON.stringify([row.ownerId, row.jobId, index]);
        const slot = slots.get(key) ?? { count: 0, missing: false };
        slot.count++;
        slot.missing ||= old;
        slots.set(key, slot);
        if (old) updates.push({ key: row.key, index });
      }
      for (const [key, { count, missing }] of slots) {
        if (count < 2 || !missing) continue;
        const [, jobId, index] = JSON.parse(key) as [string, string, number];
        conflicts.push({ jobId, index, reason: "Multiple gallery rows for one output" });
      }
    }
    const applied = Boolean(apply && db && updates.length && !conflicts.length);
    if (applied) {
      const update = db!.prepare(
        "UPDATE studio_gallery SET value = json_set(value, '$.index', ?) WHERE key = ?",
      );
      for (const { key, index } of updates) update.run(index, key);
    }
    return { missing, updates: updates.length, conflicts, applied };
  };
  const filename = databaseFile(dataDir);
  if (!fs.existsSync(filename)) return plan();
  if (apply) return runtimeTransaction(dataDir, () => plan(runtimeDatabase(dataDir)));
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    return plan(db);
  } finally {
    db.close();
  }
}
