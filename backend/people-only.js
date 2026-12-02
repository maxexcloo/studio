import fs from "node:fs";
import path from "node:path";

import { readJsonFile, writeJsonFile } from "./json-store.js";
import {
  databaseFile,
  deleteRuntimeDocument,
  ownerDocuments,
  runtimeDatabase,
  savedDocument,
  writeRuntimeDocument,
} from "./persistence/runtime.ts";

/** What a person keeps (shared/characters.ts Character). */
const personFields = ["id", "name", "description", "referenceIds", "createdAt", "updatedAt"];
/** The prompt instructions only the removed card paths used. */
const retiredInstructions = [
  "card-description-ideas",
  "character-sheet",
  "describe-outfit",
  "describe-scene",
  "dream-with-optional-cards",
  "find-recurring-cards",
  "ideas-with-applied-cards",
  "improve-card",
  "keep-applied-cards",
  "rate-card-reference",
  "rate-character-reference",
  "rate-outfit-reference",
  "rate-scene-reference",
  "sheet-from-caption",
  "sheet-from-image",
  "use-liked-cards",
];
const cardUndo = (entry) => Boolean(entry?.undo?.card);

/**
 * The migrate-runtime step that leaves People alone of Studio's cards: each character keeps its
 * id, name, description and images (the first its primary), losing views, sheets, story fields,
 * ratings and pending portraits or candidates, and one without images goes; outfit, scene and
 * Library Inbox documents and the face-check leftovers (document and folder) go; Dream's Inbox
 * loses its card proposals, snoozes, declines and saved-card Undo; a project's pin keeps only its
 * character; gallery results lose their dead card suggestions and Dream's card context; and the
 * retired prompt instructions leave the bundled baselines. Safe while Studio runs: each document
 * is read and written in one turn, and the gallery rows in one statement. Plans by default;
 * `apply` writes. A second run finds nothing.
 */
export function peopleOnly(dataDir, { apply = false } = {}) {
  const writes = [];
  const deletes = [];
  const people = { kept: 0, dropped: 0, trimmed: 0 };
  for (const { name, value } of ownerDocuments(dataDir, "characters")) {
    const characters = Array.isArray(value?.characters) ? value.characters : [];
    const kept = characters
      .filter((character) => character.referenceIds?.length)
      .map((character) =>
        Object.fromEntries(personFields.map((field) => [field, character[field]])),
      );
    people.kept += kept.length;
    people.dropped += characters.length - kept.length;
    const trimmed = characters.filter((character) =>
      Object.keys(character).some((field) => !personFields.includes(field)),
    ).length;
    people.trimmed += trimmed;
    if (trimmed || kept.length !== characters.length)
      writes.push({ name, value: { characters: kept } });
  }
  for (const kind of ["outfits", "scenes", "card-inbox"])
    for (const { name } of ownerDocuments(dataDir, kind)) deletes.push(name);
  if (savedDocument(dataDir, "face-check") !== undefined) deletes.push("face-check");
  const inboxes = [];
  for (const { name, value } of ownerDocuments(dataDir, "inbox")) {
    if (!value || typeof value !== "object") continue;
    const next = {
      ...value,
      proposals: (value.proposals ?? []).filter((proposal) => proposal.kind !== "card"),
      accepted: (value.accepted ?? []).filter((entry) => !cardUndo(entry)),
      snoozed: (value.snoozed ?? []).filter((entry) => !entry.key?.startsWith("card:")),
      ...(value.declined
        ? { declined: value.declined.filter((entry) => entry.proposal?.kind !== "card") }
        : {}),
    };
    delete next.autoSaved;
    if (JSON.stringify(next) === JSON.stringify(value)) continue;
    inboxes.push(name);
    writes.push({ name, value: next });
  }
  const projects = [];
  for (const { name, value } of ownerDocuments(dataDir, "projects")) {
    let changed = false;
    const list = (value?.projects ?? []).map((project) => {
      if (!project.cards || Object.keys(project.cards).every((key) => key === "characters"))
        return project;
      changed = true;
      projects.push(project.id);
      const { cards, ...rest } = project;
      return cards.characters ? { ...rest, cards: { characters: cards.characters } } : rest;
    });
    if (changed) writes.push({ name, value: { ...value, projects: list } });
  }
  const galleryWhere =
    "json_type(value, '$.cardSuggestions') IS NOT NULL OR json_type(value, '$.dream.cardContext') IS NOT NULL";
  const results = fs.existsSync(databaseFile(dataDir))
    ? runtimeDatabase(dataDir)
        .prepare(`SELECT count(*) AS count FROM studio_gallery WHERE ${galleryWhere}`)
        .get().count
    : 0;
  const folder = path.join(dataDir, "face-check");
  const faceCheckFolder = fs.existsSync(folder);
  const defaultsFile = path.join(dataDir, "history", "prompt-instructions", "defaults.json");
  const defaults = fs.existsSync(defaultsFile) ? readJsonFile(defaultsFile) : null;
  const instructions = retiredInstructions.filter((id) =>
    Object.hasOwn(defaults?.instructions ?? {}, id),
  );
  const plan = {
    applied: apply,
    people,
    documents: deletes,
    inboxes,
    projects,
    results,
    faceCheckFolder,
    instructions,
  };
  if (!apply) return plan;
  for (const { name, value } of writes) writeRuntimeDocument(dataDir, name, value);
  for (const name of deletes) deleteRuntimeDocument(dataDir, name);
  if (results)
    runtimeDatabase(dataDir)
      .prepare(
        `UPDATE studio_gallery SET value = json_remove(value, '$.cardSuggestions', '$.dream.cardContext') WHERE ${galleryWhere}`,
      )
      .run();
  if (faceCheckFolder) fs.rmSync(folder, { recursive: true, force: true });
  if (instructions.length) {
    for (const id of instructions) delete defaults.instructions[id];
    writeJsonFile(defaultsFile, defaults);
  }
  return plan;
}
