import crypto from "node:crypto";

import {
  cardsOff,
  characterLead,
  keepsIdentity,
  maxCardDescription,
  maxCardName,
  maxCards,
  maxCharacterImages,
} from "../shared/characters.ts";
import { slotCapacity, slotGroups } from "../shared/profiles.ts";
import { mayUseFeature } from "./account-policy.js";
import { dataDir } from "./data-dir.js";
import { directRoute } from "./domain/direct-route.ts";
import { ownerDocumentName, savedDocument, writeRuntimeDocument } from "./persistence/runtime.ts";
import { referenceAssetMetadataForAccount, referenceExistsForAccount } from "./references.js";
import { localRefusal } from "./route-access.js";

/**
 * Each account's characters (shared/characters.ts), its `characters:<key>` document (runtime.ts
 * ownerDocumentName) holding `{ characters: [...] }`. A character's images are reference asset IDs
 * the account owns (references.js), never copies.
 */
const document = (ownerId = "") => ownerDocumentName("characters", ownerId);

export function listCharacters(ownerId = "") {
  const value = savedDocument(dataDir, document(ownerId));
  return Array.isArray(value?.characters) ? value.characters : [];
}

const save = (ownerId, characters) =>
  writeRuntimeDocument(dataDir, document(ownerId), { characters });

const assetOf = (account, id) => {
  try {
    return referenceAssetMetadataForAccount(account, id);
  } catch {
    return null;
  }
};

/** A character as the account sees it: its images that still exist, as reference assets. */
export function shownCharacter(account, character) {
  const references = character.referenceIds.flatMap((id) => {
    const asset = assetOf(account, id);
    return asset ? [asset] : [];
  });
  return { ...character, references, missing: character.referenceIds.length - references.length };
}

export class CardError extends Error {
  status = 400;
}

/** The fields a request may set on a character, checked; images must be references the account owns. */
function cleanCharacter(account, body) {
  const name = String(body?.name || "").trim();
  const description = String(body?.description || "").trim();
  const ids = Array.isArray(body?.referenceIds) ? [...new Set(body.referenceIds.map(String))] : [];
  if (!name) throw new CardError("Name the person.");
  if (name.length > maxCardName)
    throw new CardError(`Keep the name within ${maxCardName} characters.`);
  if (description.length > maxCardDescription)
    throw new CardError(`Keep the description within ${maxCardDescription} characters.`);
  if (!ids.length || ids.length > maxCharacterImages)
    throw new CardError(`Choose 1 to ${maxCharacterImages} images.`);
  if (!ids.every((id) => referenceExistsForAccount(account, id)))
    throw new CardError("One of those images is gone.");
  return { name, description, referenceIds: ids };
}

/** Saves a new character for the account from `fields` and returns it; a CardError answers 400. */
export function createCharacter(account, fields) {
  const ownerId = account?.userId || "";
  const characters = listCharacters(ownerId);
  if (characters.length >= maxCards) throw new CardError(`An account can keep ${maxCards} people.`);
  const now = new Date().toISOString();
  const character = {
    id: `chr-${crypto.randomUUID()}`,
    ...cleanCharacter(account, fields),
    createdAt: now,
    updatedAt: now,
  };
  save(ownerId, [...characters, character]);
  return character;
}

/** Saves `fields` over the account's character `id` and returns it, undefined when it's gone. */
export function editCharacter(account, id, fields) {
  const ownerId = account?.userId || "";
  const characters = listCharacters(ownerId);
  const index = characters.findIndex((character) => character.id === id);
  if (index < 0) return undefined;
  const character = {
    ...characters[index],
    ...cleanCharacter(account, fields),
    updatedAt: new Date().toISOString(),
  };
  save(ownerId, characters.with(index, character));
  return character;
}

/** Deletes one of the account's characters; answers whether it was there. */
export function deleteCharacter(ownerId, id) {
  const characters = listCharacters(ownerId);
  const rest = characters.filter((character) => character.id !== id);
  if (rest.length === characters.length) return false;
  save(ownerId, rest);
  return true;
}

/** Why the account may not use characters, as a route's answer, or null. */
export const refusal = (account) => {
  if (!account) return localRefusal(account);
  if (!mayUseFeature(account, "characters"))
    return { status: 403, payload: { ok: false, error: cardsOff } };
  return null;
};

/**
 * The run's references with each character's other images after the one placed, in the free
 * places of its slot's linked stack (slotGroups) on a `profile` that keeps faces from its
 * references; never a start or end frame. Only for a run with one character, whose images are
 * all it shows.
 */
export function characterReferences({ references, characters, profile }) {
  const present = characters.filter((character) =>
    references.some((asset) => asset.assetId === character.referenceIds[0]),
  );
  if (present.length !== 1 || !profile || !keepsIdentity(profile)) return references;
  const [character] = present;
  const { slot } = references.find((asset) => asset.assetId === character.referenceIds[0]);
  const group = slotGroups(profile.mediaInputs).find((slots) =>
    slots.some((input) => input.id === slot),
  );
  if (!group || slotCapacity(group) < 2 || ["start", "end"].includes(group[0].role))
    return references;
  const free = group.flatMap((input) =>
    Array.from(
      { length: (input.max || 1) - references.filter((asset) => asset.slot === input.id).length },
      () => input.id,
    ),
  );
  const others = character.referenceIds
    .filter((id) => !references.some((asset) => asset.assetId === id))
    .slice(0, free.length);
  return [...references, ...others.map((assetId, index) => ({ assetId, slot: free[index] }))];
}

/**
 * The run's prompt with each character's lead naming the images the run sends of it: in the
 * plural where it sends several, and by number, in the `profile`'s slot order, where several
 * characters share the run, so each person is drawn from their own images.
 */
export function characterPrompt({ prompt, references, characters, profile }) {
  const ordered = profile?.mediaInputs?.length
    ? profile.mediaInputs.flatMap((slot) => references.filter((asset) => asset.slot === slot.id))
    : references;
  const sent = characters.flatMap((character) => {
    const own = new Set(character.referenceIds);
    const numbers = ordered.flatMap((asset, index) => (own.has(asset.assetId) ? [index + 1] : []));
    const lead = characterLead(character.description);
    return numbers.length && prompt.includes(lead) ? [{ character, lead, numbers }] : [];
  });
  return sent.reduce(
    (text, { character, lead, numbers }) =>
      text.replace(
        lead,
        characterLead(character.description, true, sent.length > 1 ? numbers : numbers.length),
      ),
    prompt,
  );
}

/**
 * List, create, update and delete the account's characters at `/api/characters` (shared with MCP
 * through directRoute), behind the Characters feature (account-policy.js).
 */
export function registerCardRoutes(app) {
  /** `run(account, ownerId, input)` once the account may use characters; CardErrors answer 400. */
  const route = (method, path, run) =>
    directRoute(app, method, path, (account, input) => {
      const refused = refusal(account);
      if (refused) return refused;
      try {
        return run(account, account?.userId || "", input);
      } catch (error) {
        if (!(error instanceof CardError)) throw error;
        return { status: error.status, payload: { ok: false, error: error.message } };
      }
    });
  const missing = { status: 404, payload: { ok: false, error: "No such person." } };
  const reply = (status, account, character) => ({
    status,
    payload: { ok: true, character: shownCharacter(account, character) },
  });

  route("GET", "/api/characters", (account, ownerId) => ({
    status: 200,
    payload: {
      characters: listCharacters(ownerId).map((character) => shownCharacter(account, character)),
    },
  }));
  route("POST", "/api/characters", (account, _ownerId, { body }) =>
    reply(201, account, createCharacter(account, body)),
  );
  route("PUT", "/api/characters/:id", (account, _ownerId, { params, body }) => {
    const character = editCharacter(account, params.id, body);
    return character ? reply(200, account, character) : missing;
  });
  route("DELETE", "/api/characters/:id", (_account, ownerId, { params }) =>
    deleteCharacter(ownerId, params.id) ? { status: 200, payload: { ok: true } } : missing,
  );
}
