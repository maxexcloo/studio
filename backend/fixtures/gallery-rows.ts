import type { DatabaseSync } from "node:sqlite";

import { galleryKey } from "../persistence/gallery-rows.ts";

export function readGalleryRows(db: DatabaseSync): unknown[] {
  return (db.prepare("SELECT value FROM studio_gallery").all() as { value: string }[]).map((row) =>
    JSON.parse(row.value),
  );
}

/** Seeds raw rows before a test reads them through the production store. */
export function writeGalleryRows(
  db: DatabaseSync,
  items: NonNullable<Parameters<typeof galleryKey>[0]>[],
) {
  const upsert = db.prepare(
    "INSERT INTO studio_gallery (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of items) upsert.run(galleryKey(item), JSON.stringify(item));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
