import fs from "node:fs";
import path from "node:path";

import { userWorkflowsDir } from "../generation/custom-workflows.ts";
import { type ModelProfile, profileModelFiles } from "../model/models.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { runtimeDatabase } from "../persistence/runtime.ts";

/** Each saved profile definition: its name, declared family and text. */
export async function profileDefinitions() {
  const names = await fs.promises.readdir(userWorkflowsDir).catch(() => []);
  const definitions = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const text = await fs.promises
      .readFile(path.join(userWorkflowsDir, name), "utf8")
      .catch(() => "");
    let block: { family?: unknown } = {};
    try {
      const parsed = JSON.parse(text);
      block = parsed.studio || {};
    } catch {
      /* Unreadable definitions still count as naming the files they mention. */
    }
    definitions.push({
      name: name.replace(/\.json$/, ""),
      family: String(block.family || ""),
      text,
    });
  }
  return definitions;
}

/**
 * What still uses a model file, so an update removes the old one only when nothing does
 * (Decision 4).
 */
export async function modelFileReferences(
  { file }: { file?: string },
  catalogueModels: () => Promise<{ profiles?: ModelProfile[] }>,
  { includePresets = true } = {},
) {
  if (!file) return [];
  const quoted = JSON.stringify(file);
  const users = (await profileDefinitions())
    .filter((definition) => definition.text.includes(quoted))
    .map((definition) => `the ${definition.name} profile`);
  for (const profile of (await catalogueModels().catch(() => ({ profiles: [] }))).profiles || []) {
    if (profileModelFiles(profile).includes(file) && !users.includes(`the ${profile.id} profile`))
      users.push(`the ${profile.displayName || profile.label || profile.id} profile`);
  }
  if (!includePresets) return users;
  const db = runtimeDatabase(dataDir);
  const saved = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'studio_user_presets'").get()
    ? db
        .prepare("SELECT count(*) AS count FROM studio_user_presets WHERE instr(record, ?)")
        .get(quoted)?.count
    : 0;
  if (saved) users.push(saved === 1 ? "a saved preset" : `${saved} saved presets`);
  return users;
}
