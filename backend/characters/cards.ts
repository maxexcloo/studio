import crypto from "node:crypto";

import {
  type Character,
  cardsOff,
  characterLead,
  characterMentions,
  keepsIdentity,
  maxCardDescription,
  maxCardName,
  maxCards,
  maxCharacterImages,
} from "../../shared/characters.ts";
import { pictureSlots } from "../../shared/profiles.ts";
import { mayUseFeature } from "../account/account-policy.ts";
import type { DomainResponse } from "../domain/admission.ts";
import { type RouteAccount, type RouteRun, directRoute } from "../domain/direct-route.ts";
import { localRefusal } from "../http/route-access.ts";
import { dataDir } from "../persistence/data-dir.ts";
import { ownerDocumentName, savedDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import {
  referenceAssetMetadataForAccount,
  referenceExistsForAccount,
} from "../reference/references.ts";

/**
 * Each account's characters (shared/characters.ts), its `characters:<key>` document (runtime.ts
 * ownerDocumentName) holding `{ characters: [...] }`. A character's images are reference asset IDs
 * the account owns (references.ts), never copies.
 */
const document = (ownerId = "") => ownerDocumentName("characters", ownerId);

export function listCharacters(ownerId = ""): Character[] {
  const value = savedDocument(dataDir, document(ownerId)) as { characters?: unknown } | null;
  return Array.isArray(value?.characters) ? value.characters : [];
}

const save = (ownerId: string, characters: Character[]) =>
  writeRuntimeDocument(dataDir, document(ownerId), { characters });

const assetOf = (account: RouteAccount, id: string) => {
  try {
    return referenceAssetMetadataForAccount(account, id);
  } catch {
    return null;
  }
};

/** A character as the account sees it: its images that still exist, as reference assets. */
export function shownCharacter(account: RouteAccount, character: Character) {
  const references = character.referenceIds.flatMap((id) => {
    const asset = assetOf(account, id);
    return asset ? [asset] : [];
  });
  return { ...character, references, missing: character.referenceIds.length - references.length };
}

export class CardError extends Error {
  status = 400;
}

type CharacterFields = { name?: unknown; description?: unknown; referenceIds?: unknown };

/** The fields a request may set on a character, checked; images must be references the account owns. */
function cleanCharacter(account: RouteAccount, body?: CharacterFields | null) {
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
function createCharacter(account: RouteAccount, fields?: CharacterFields | null) {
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
function editCharacter(account: RouteAccount, id: string, fields?: CharacterFields | null) {
  const ownerId = account?.userId || "";
  const characters = listCharacters(ownerId);
  const index = characters.findIndex((character) => character.id === id);
  if (index < 0) return undefined;
  const character = {
    ...characters[index],
    ...cleanCharacter(account, fields),
    updatedAt: new Date().toISOString(),
  };
  save(
    ownerId,
    characters.map((entry, position) => (position === index ? character : entry)),
  );
  return character;
}

/** Deletes one of the account's characters; answers whether it was there. */
export function deleteCharacter(ownerId: string, id: string) {
  const characters = listCharacters(ownerId);
  const rest = characters.filter((character) => character.id !== id);
  if (rest.length === characters.length) return false;
  save(ownerId, rest);
  return true;
}

/** Why the account may not use characters, as a route's answer, or null. */
export const refusal = (account: RouteAccount) => {
  if (!account) return localRefusal(account);
  if (!mayUseFeature(account, "characters")) return { status: 403, payload: { error: cardsOff } };
  return null;
};

type PeopleOptions = {
  prompt: string;
  references: { assetId: string; slot: string; strength?: number }[];
  characters: Character[];
  profile?:
    | (Parameters<typeof keepsIdentity>[0] & {
        mediaInputs?: { id: string; role?: string; kind?: string; max?: number }[];
      })
    | null;
};

/**
 * A run's prompt and references for the people its prompt names as `@Name` (characterMentions).
 * On a `profile` that keeps faces from its references (keepsIdentity), each person's primary image
 * joins the free plain reference slots, then a lone person's other images where there is room; a
 * lead per person names the images it is drawn from, by number in the profile's slot order where
 * several people share the run, and each mention becomes that person. Elsewhere a mention becomes
 * the person's name and looks. Images already placed are not added again, so a rerun of the typed
 * prompt with its run's references comes out the same. Throws a CardError where a primary image
 * finds no slot.
 */
export function withPeople({ prompt, references, characters, profile }: PeopleOptions) {
  const named = characterMentions(prompt, characters);
  if (!named.length) return { prompt, references };
  let placed = references;
  const slots = profile && keepsIdentity(profile) ? profile.mediaInputs : undefined;
  if (slots) {
    const free = pictureSlots(slots)
      .filter((slot) => !slot.role || slot.role === "reference")
      .flatMap((slot) =>
        Array.from(
          {
            length: Math.max(
              0,
              (slot.max || 1) - placed.filter((asset) => asset.slot === slot.id).length,
            ),
          },
          () => slot.id,
        ),
      );
    const wanted = [
      ...named.map(({ character }) => [character, character.referenceIds[0]] as const),
      ...(named.length === 1
        ? named[0].character.referenceIds.slice(1).map((id) => [named[0].character, id] as const)
        : []),
    ];
    for (const [character, assetId] of wanted) {
      if (placed.some((asset) => asset.assetId === assetId)) continue;
      const slot = free.shift();
      if (slot) placed = [...placed, { assetId, slot }];
      else if (assetId === character.referenceIds[0])
        throw new CardError(
          `There's no reference slot left for ${character.name}: remove a reference or choose a model that takes more.`,
        );
    }
  }
  const ordered = slots
    ? slots.flatMap((slot) => placed.filter((asset) => asset.slot === slot.id))
    : [];
  const shown = named.map(({ character, mentions }) => {
    const own = new Set(character.referenceIds);
    const numbers = ordered.flatMap((asset, index) => (own.has(asset.assetId) ? [index + 1] : []));
    const source = named.length > 1 ? numbers : numbers.length;
    return { character, mentions, numbers, source };
  });
  const lookOf = (description: string) => description.trim().replace(/[\s.,;:]+$/, "");
  let text = prompt;
  const replacements = shown
    .flatMap(({ character, mentions, numbers, source }) =>
      mentions.map(({ at, length }) => ({
        at,
        length,
        with: numbers.length
          ? characterLead("", true, source).replace(/ with the same face, hair and build\.$/, "")
          : [character.name, lookOf(character.description)].filter(Boolean).join(", "),
      })),
    )
    .sort((a, b) => b.at - a.at);
  for (const { at, length, with: words } of replacements) {
    const opens = !text.slice(0, at).trim() || /[.!?]\s*$/.test(text.slice(0, at));
    const phrase = opens ? words : words.replace(/^The /, "the ");
    text = text.slice(0, at) + phrase + text.slice(at + length);
  }
  const leads = shown
    .filter(({ numbers }) => numbers.length)
    .map(({ character, source }) => characterLead(character.description, true, source));
  return { prompt: [...leads, text.trim()].filter(Boolean).join(" "), references: placed };
}

/**
 * List, create, update and delete the account's characters at `/api/characters` (shared with MCP
 * through directRoute), behind the Characters feature (account-policy.ts).
 */
export function registerCardRoutes(app: object) {
  /** `run(account, ownerId, input)` once the account may use characters; CardErrors answer 400. */
  const route = (
    method: string,
    path: string,
    run: (account: RouteAccount, ownerId: string, input: Parameters<RouteRun>[1]) => DomainResponse,
  ) =>
    directRoute(app, method, path, (account, input) => {
      const refused = refusal(account);
      if (refused) return refused;
      try {
        return run(account, account?.userId || "", input);
      } catch (error) {
        if (!(error instanceof CardError)) throw error;
        return { status: error.status, payload: { error: error.message } };
      }
    });
  const missing = { status: 404, payload: { error: "No such person." } };
  const reply = (status: number, account: RouteAccount, character: Character) => ({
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
