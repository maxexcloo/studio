/**
 * Merge Duplicate Profiles (MCP maintenance tool): an administrator's explicit, repeatable action,
 * never run at startup.
 *
 * Two profile files are duplicates when they share a name and kind and run the same definition:
 * the same graph (node titles aside), the same profile block apart from id, name and description,
 * the same guide binding and negatives, and the same AI-Drafted state. The kept profile is the one
 * whose id follows `<kind>-<model>[-<variant>]-<speed>` (`video-minimax-h3-first-frame-fast`)
 * rather than an older shape or a backend ending (`-comfyui`, `-radiance`, `-cloud`); a group where no
 * single id does is listed, not merged. Same-named profiles that differ are listed with what
 * differs.
 *
 * Applying removes the removed files. Version history stays, so a seed never brings a merged id
 * back. Workflow preferences move to the kept id and the removed ids' guide bindings go (the kept
 * one has the same); gallery records, presets, jobs and taste signals keep the ids they hold and
 * report the profile as missing, as after Remove Profile.
 */
import fs from "node:fs";
import path from "node:path";

import { isObject } from "../domain/values.ts";
import {
  type StudioDocument,
  graphFromJson,
  userWorkflowsDir,
} from "../generation/custom-workflows.ts";
import { listEditableProfiles, readEditableProfile } from "./editor.ts";
import { guideStore, hashOf, profileStore } from "./store.ts";
import { repointWorkflowPreferences } from "./workflow-catalogue.ts";

type DefinitionParts = Record<string, string>;
type Member = {
  id: string;
  name: string;
  kind: string;
  hash: string;
  parts: DefinitionParts;
};
type GuideBindings = {
  profiles?: Record<string, unknown>;
  negatives?: Record<string, unknown>;
};

const currentId = (id: string) =>
  /^(image|video)-[a-z0-9.-]+$/.test(id) && !/-(comfyui|radiance|cloud)$/.test(id);
const ignoredFields = new Set(["id", "name", "description"]);

/** JSON with sorted keys, so key order never makes two definitions differ. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  );
}

/** The parts of a profile that decide what it runs, each as comparable JSON. */
function parts(
  raw: StudioDocument,
  guides: GuideBindings | null | undefined,
  meta?: { aiDrafted?: boolean },
): DefinitionParts {
  const block = raw?.studio || {};
  const graph = Object.fromEntries(
    Object.entries(graphFromJson(raw) || {}).map(([id, node]) => {
      const { _meta: _title, ...rest } = node || {};
      return [id, rest];
    }),
  );
  const id = `custom:${block.id}`;
  return {
    graph: JSON.stringify(sorted(graph)),
    ...Object.fromEntries(
      Object.keys(block)
        .filter((key) => !ignoredFields.has(key))
        .map((key) => [key, JSON.stringify(sorted(block[key]))]),
    ),
    guide: JSON.stringify(sorted(guides?.profiles?.[id] ?? null)),
    negatives: JSON.stringify(sorted(guides?.negatives?.[id] ?? null)),
    aiDrafted: String(meta?.aiDrafted === true),
  };
}

const differing = (left: DefinitionParts, right: DefinitionParts) =>
  [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter((key) => left[key] !== right[key])
    .sort();

/**
 * What a merge would do now: `merges` ({from, to, name, kind}), `differing` (same name, different
 * definitions, with the parts that differ) and `unresolved` (duplicates with no single id to keep).
 * `hash` identifies the plan and every file in it, so applying refuses a stale preview.
 */
export function duplicateProfiles() {
  const guides = guideStore().read();
  const metas = profileStore({ workflowsDir: userWorkflowsDir }).metas();
  const groups = new Map<string, Member[]>();
  for (const item of listEditableProfiles()) {
    if (!item.readable) continue;
    const { text, hash } = readEditableProfile(item.id);
    const raw = JSON.parse(text);
    if ((raw?.studio?.id || item.id) !== item.id) continue;
    const key = `${item.kind}\u0000${item.name}`;
    const group = groups.get(key) || [];
    group.push({ ...item, hash, parts: parts(raw, guides, metas[item.id]) });
    groups.set(key, group);
  }
  const merges = [];
  const different = [];
  const unresolved = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const clusters = new Map<string, Member[]>();
    for (const member of members) {
      const signature = hashOf(member.parts);
      const cluster = clusters.get(signature) || [];
      cluster.push(member);
      clusters.set(signature, cluster);
    }
    const sets = [...clusters.values()].map((set) => set.sort((a, b) => a.id.localeCompare(b.id)));
    for (const set of sets) {
      if (set.length < 2) continue;
      const kept = set.filter((member) => currentId(member.id));
      if (kept.length !== 1) {
        unresolved.push({
          ids: set.map((member) => member.id),
          name: set[0].name,
          kind: set[0].kind,
          reason: kept.length
            ? "More than one id follows the <kind>-<model>-<speed> naming."
            : "No id follows the <kind>-<model>-<speed> naming.",
        });
        continue;
      }
      for (const member of set)
        if (member !== kept[0])
          merges.push({
            from: member.id,
            to: kept[0].id,
            name: member.name,
            kind: member.kind,
            fromHash: member.hash,
            toHash: kept[0].hash,
          });
    }
    if (sets.length > 1) {
      const [first, ...rest] = sets.map((set) => set[0]);
      different.push({
        name: first.name,
        kind: first.kind,
        ids: sets.flatMap((set) => set.map((member) => member.id)),
        differences: [...new Set(rest.flatMap((other) => differing(first.parts, other.parts)))],
      });
    }
  }
  merges.sort((a, b) => a.from.localeCompare(b.from));
  return {
    hash: hashOf(merges.map(({ from, to, fromHash, toHash }) => [from, to, fromHash, toHash])),
    merges,
    differing: different,
    unresolved,
  };
}

/**
 * Merges what `duplicateProfiles` previews. Nothing to merge is a no-op, so a repeat is safe;
 * otherwise `hash` must be the preview's, and a changed plan is refused (409). Returns the merges.
 * @param {{hash?: string, by?: string}} options
 */
export function mergeDuplicateProfiles({ hash, by = "" }: { hash?: string; by?: string } = {}) {
  const plan = duplicateProfiles();
  if (!plan.merges.length) return { merged: [] };
  if (hash !== plan.hash)
    throw Object.assign(
      new Error("The duplicate models changed since the preview. Preview them again."),
      { status: 409 },
    );
  const store = profileStore({ workflowsDir: userWorkflowsDir });
  for (const { from } of plan.merges) {
    const { text } = readEditableProfile(from);
    // History keeps the removed definition, and marks the id as one Studio held.
    store.record(from, text, { by, origin: "studio", note: "Before merging as a duplicate" });
  }
  for (const { from } of plan.merges) fs.rmSync(path.join(userWorkflowsDir, `${from}.json`));
  const kept = new Map(plan.merges.map(({ from, to }) => [`custom:${from}`, `custom:${to}`]));
  repointWorkflowPreferences((id) => kept.get(id) ?? id);
  guideStore().moveProfileBindings(
    { remove: plan.merges.map(({ from }) => `custom:${from}`) },
    { by, note: "Merged duplicate models" },
  );
  return {
    merged: plan.merges.map(({ from, to, name, kind }) => ({ from, to, name, kind })),
  };
}
