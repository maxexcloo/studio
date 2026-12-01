import crypto from "node:crypto";

import {
  activeCharacterViewCandidates,
  cardKinds,
  cardsOff,
  characterTraits,
  characterViews,
  maxCardDescription,
  maxCardName,
  maxCards,
  maxCharacterAge,
  maxCharacterTrait,
  maxSceneAngles,
  maxSceneCamera,
  minCharacterAge,
  reservedCharacterViews,
} from "../shared/characters.ts";
import { mayUseFeature } from "./account-policy.js";
import { dataDir } from "./data-dir.js";
import { inferredCards, isCardSource } from "./domain/card-inference.ts";
import { directRoute } from "./domain/direct-route.ts";
import { eachGalleryItem, filterVisibleGallery, galleryJobItems } from "./gallery/store.js";
import {
  ownerDocumentName,
  runtimeTransaction,
  savedDocument,
  writeRuntimeDocument,
} from "./persistence/runtime.ts";
import {
  referenceAssetForAccount,
  referenceAssetMetadataForAccount,
  referenceExistsForAccount,
} from "./references.js";
import { localRefusal } from "./route-access.js";

/**
 * Each account's cards of one kind (shared/characters.ts cardKinds), its `<kind>:<key>` document
 * (runtime.ts ownerDocumentName) holding `{ <kind>: [...] }`. A card's images are reference asset
 * IDs the account owns (references.js), never copies.
 */
const document = (kind, ownerId = "") => ownerDocumentName(kind, ownerId);

export function listCards(kind, ownerId = "") {
  const value = savedDocument(dataDir, document(kind, ownerId));
  return Array.isArray(value?.[kind]) ? value[kind] : [];
}

const save = (kind, ownerId, cards) =>
  writeRuntimeDocument(dataDir, document(kind, ownerId), { [kind]: cards });

/** Saves `change(card)` of the account's `kind` card `id` and returns it; undefined when it's gone. */
export function updateCard(kind, ownerId, id, change) {
  const cards = listCards(kind, ownerId);
  const index = cards.findIndex((card) => card.id === id);
  if (index < 0) return undefined;
  const card = change(cards[index]);
  save(kind, ownerId, cards.with(index, card));
  return card;
}

/** The account's card waiting on the comparison `comparisonId` (Generate References), with its kind. */
export function cardOf(ownerId, comparisonId) {
  if (!comparisonId) return;
  for (const kind of Object.keys(cardKinds)) {
    for (const card of listCards(kind, ownerId)) {
      if (card.candidates === comparisonId) return { kind, card };
      if (kind !== "characters") continue;
      const view = characterViews.find((role) => card.viewCandidates?.[role] === comparisonId);
      if (view) return { kind, card, view };
    }
  }
}

/**
 * Keeps the comparison's pick in the card's images, replacing the approved view in its slot.
 */
export function addPickedReference(ownerId, comparisonId, itemId) {
  const found = cardOf(ownerId, comparisonId);
  if (!found || found.card.referenceIds.includes(itemId)) return;
  const { kind, card, view } = found;
  const { max } = cardKinds[kind].images;
  const previous = view ? card.referenceIds.indexOf(card.views?.[view]) : -1;
  const reserved = reservedCharacterViews(card.views, card.viewCandidates);
  if (previous < 0 && max > 1 && card.referenceIds.length + reserved - Number(Boolean(view)) >= max)
    return;
  if (view && !referenceExistsForAccount({ userId: ownerId }, itemId)) return;
  updateCard(kind, ownerId, card.id, (current) => ({
    ...current,
    referenceIds:
      max === 1
        ? [itemId]
        : previous < 0
          ? [...current.referenceIds, itemId]
          : current.referenceIds.with(previous, itemId),
    ...(view ? { views: { ...current.views, [view]: itemId } } : {}),
    updatedAt: new Date().toISOString(),
  }));
}

const assetOf = (account, id) => {
  try {
    return referenceAssetMetadataForAccount(account, id);
  } catch {
    return null;
  }
};

/** Whether any of the account's results of `jobId` failed or was cancelled. */
const jobFailed = (account, jobId) =>
  galleryJobItems(jobId).some(
    (item) =>
      (item.ownerId || "") === (account?.userId || "") &&
      ["failed", "cancelled"].includes(item.status),
  );

/**
 * A character's sheet as the account sees it: its panels that still exist, as reference assets
 * with their role, and how far Make Sheet has come (`making` until its panels are kept).
 */
function shownSheet(account, sheet) {
  const failed = jobFailed(account, sheet.jobId);
  return {
    jobId: sheet.jobId,
    at: sheet.at,
    status: sheet.panels ? "done" : sheet.error || failed ? "failed" : "making",
    ...(sheet.error ? { error: sheet.error } : {}),
    panels: (sheet.panels || []).flatMap(({ role, referenceId }) => {
      const asset = assetOf(account, referenceId);
      return asset ? [{ ...asset, role }] : [];
    }),
  };
}

/**
 * A card as the account sees it: its images that still exist, as reference assets, a character's
 * portrait while it is made and its sheet.
 */
export function shownCard(account, character) {
  const references = character.referenceIds.flatMap((id) => {
    const asset = assetOf(account, id);
    return asset ? [asset] : [];
  });
  return {
    ...character,
    rating: character.rating ?? null,
    references,
    missing: character.referenceIds.length - references.length,
    ...(character.portrait
      ? {
          portrait: {
            jobId: character.portrait.jobId,
            status: jobFailed(account, character.portrait.jobId) ? "failed" : "making",
          },
        }
      : {}),
    ...(character.sheet ? { sheet: shownSheet(account, character.sheet) } : {}),
  };
}

export class CardError extends Error {
  status = 400;
}

/** A character's age and story (shared/characters.ts characterTraits), checked; empty ones are left out. */
function cleanTraits(body, previous) {
  const traits = {};
  for (const key of characterTraits) {
    if (body?.[key] === undefined && previous?.[key] !== undefined) {
      traits[key] = previous[key];
      continue;
    }
    const value = String(body?.[key] || "").trim();
    if (value.length > maxCharacterTrait)
      throw new CardError(`Keep the ${key} within ${maxCharacterTrait} characters.`);
    if (value) traits[key] = value;
  }
  if (body?.age === undefined && previous?.age !== undefined) traits.age = previous.age;
  else if (body?.age !== undefined && body.age !== null && body.age !== "") {
    const age = Number(body.age);
    if (!Number.isInteger(age) || age < minCharacterAge || age > maxCharacterAge)
      throw new CardError(`Give an age from ${minCharacterAge} to ${maxCharacterAge}.`);
    traits.age = age;
  }
  return traits;
}

/**
 * A scene's fixed layout and approved camera angles, checked; left out of `body`, they stay as
 * they were, less any angle image no longer among the card's images (`ids`).
 */
function cleanScene(body, previous, ids) {
  const layout = String(body?.layout ?? previous?.layout ?? "").trim();
  if (layout.length > maxCardDescription)
    throw new CardError(`Keep the layout within ${maxCardDescription} characters.`);
  const given = body?.angles ?? previous?.angles ?? [];
  if (!Array.isArray(given) || given.length > maxSceneAngles)
    throw new CardError(`Keep up to ${maxSceneAngles} camera angles.`);
  const angles = given.map((angle) => {
    const name = String(angle?.name || "").trim();
    const camera = String(angle?.camera || "").trim();
    const referenceId = angle?.referenceId ? String(angle.referenceId) : "";
    if (!name || name.length > maxCardName)
      throw new CardError(`Name each camera angle in at most ${maxCardName} characters.`);
    if (!camera || camera.length > maxSceneCamera)
      throw new CardError(`Describe each camera angle in at most ${maxSceneCamera} characters.`);
    if (referenceId && body?.angles && !ids.includes(referenceId))
      throw new CardError("Choose one of the scene's images for each camera angle.");
    return { name, camera, ...(ids.includes(referenceId) ? { referenceId } : {}) };
  });
  if (new Set(angles.map(({ name }) => name.toLowerCase())).size !== angles.length)
    throw new CardError("Give each camera angle a different name.");
  return { ...(layout ? { layout } : {}), ...(angles.length ? { angles } : {}) };
}

/**
 * The fields a request may set on a `kind` card, checked; images must be references the account
 * owns. A character waiting on its portrait or candidates (`pending`) may have none yet.
 */
export function cleanCard(kind, account, body, pending = false, previous) {
  const { name: noun, images } = cardKinds[kind];
  const name = String(body?.name || "").trim();
  const description = String(body?.description || "").trim();
  const traits = kind === "characters" ? cleanTraits(body, previous) : {};
  const preserveReferences = kind === "characters" && previous && body?.referenceIds === undefined;
  const ids = preserveReferences
    ? previous.referenceIds
    : Array.isArray(body?.referenceIds)
      ? [...new Set(body.referenceIds.map(String))]
      : [];
  if (!name) throw new CardError(`Name the ${noun}.`);
  if (name.length > maxCardName)
    throw new CardError(`Keep the name within ${maxCardName} characters.`);
  if (description.length > maxCardDescription)
    throw new CardError(`Keep the description within ${maxCardDescription} characters.`);
  if (!images.min && !description) throw new CardError(`Describe the ${noun}.`);
  if ((ids.length < images.min && !(pending && !ids.length)) || ids.length > images.max)
    throw new CardError(
      images.min
        ? `Choose ${images.min} to ${images.max} images.`
        : `Choose at most ${images.max} image.`,
    );
  if (!preserveReferences && !ids.every((id) => referenceExistsForAccount(account, id)))
    throw new CardError("One of those images is gone.");
  const views =
    body?.views === undefined && previous?.views
      ? Object.fromEntries(Object.entries(previous.views).filter(([, id]) => ids.includes(id)))
      : body?.views;
  if (
    kind === "characters" &&
    views !== undefined &&
    (!views ||
      typeof views !== "object" ||
      Array.isArray(views) ||
      !Object.entries(views).every(
        ([role, id]) => characterViews.includes(role) && ids.includes(id),
      ) ||
      new Set(Object.values(views)).size !== Object.keys(views).length)
  )
    throw new CardError("Choose a different card image for each view.");
  return {
    name,
    description,
    ...traits,
    referenceIds: ids,
    ...(kind === "characters" && views && Object.keys(views).length ? { views } : {}),
    ...(kind === "scenes" ? cleanScene(body, previous, ids) : {}),
  };
}

/** Refuses a new `kind` card where the account keeps as many as it may. */
export function checkRoom(kind, ownerId) {
  if (listCards(kind, ownerId).length >= maxCards)
    throw new CardError(`An account can keep ${maxCards} ${kind}.`);
}

/**
 * Saves a new `kind` card for the account from `fields` and returns it; a CardError answers 400. A
 * new character may wait on a portrait job of the account's (`portrait: { jobId, sheet }`), which
 * becomes its first image (character-sheets.js), or on the comparison `candidates` whose pick
 * becomes one (card-references.js).
 */
export function createCard(account, kind, fields, candidates = "", view) {
  const ownerId = account?.userId || "";
  checkRoom(kind, ownerId);
  const jobId = kind === "characters" ? String(fields?.portrait?.jobId || "") : "";
  if (jobId && !/^[\w-]{1,100}$/.test(jobId)) throw new CardError("That portrait job is unknown.");
  const now = new Date().toISOString();
  const card = {
    id: `${cardKinds[kind].prefix}-${crypto.randomUUID()}`,
    ...cleanCard(kind, account, fields, Boolean(jobId || candidates)),
    ...(jobId ? { portrait: { jobId, ...(fields.portrait.sheet ? { sheet: true } : {}) } } : {}),
    ...(candidates ? (view ? { viewCandidates: { [view]: candidates } } : { candidates }) : {}),
    createdAt: now,
    updatedAt: now,
  };
  save(kind, ownerId, [...listCards(kind, ownerId), card]);
  return card;
}

/**
 * Saves `fields` over the account's `kind` card `id` and returns it, undefined when it's gone; with
 * `candidates`, the card waits on that comparison (card-references.js).
 */
export function editCard(account, kind, id, fields, candidates = "", view) {
  const ownerId = account?.userId || "";
  const cards = listCards(kind, ownerId);
  const index = cards.findIndex((card) => card.id === id);
  if (index < 0) return undefined;
  // Images end a portrait's wait. Explicitly cleared story fields fall away.
  const previous = cards[index];
  const {
    age: _age,
    views: _views,
    layout: _layout,
    angles: _angles,
    viewCandidates,
    ...kept
  } = previous;
  for (const key of characterTraits) delete kept[key];
  if (fields?.referenceIds?.length) delete kept.portrait;
  if (candidates && !view) kept.candidates = candidates;
  const cleaned = cleanCard(
    kind,
    account,
    fields,
    Boolean(kept.portrait || kept.candidates || view || viewCandidates),
    previous,
  );
  const comparisons = activeCharacterViewCandidates(previous, cleaned.views);
  if (view) comparisons[view] = candidates;
  if (kind === "characters") {
    if (
      !cleaned.referenceIds.length &&
      !kept.portrait &&
      !kept.candidates &&
      !Object.keys(comparisons).length
    )
      throw new CardError(`Choose 1 to ${cardKinds.characters.images.max} images.`);
    if (
      cleaned.referenceIds.length + reservedCharacterViews(cleaned.views, comparisons) >
      cardKinds.characters.images.max
    )
      throw new CardError("Leave an image slot open for each view awaiting approval.");
  }
  const card = {
    ...kept,
    ...cleaned,
    ...(Object.keys(comparisons).length ? { viewCandidates: comparisons } : {}),
    updatedAt: new Date().toISOString(),
  };
  save(kind, ownerId, cards.with(index, card));
  return card;
}

/** Deletes one of the account's `kind` cards; answers whether it was there. */
export function deleteCard(ownerId, kind, id) {
  const cards = listCards(kind, ownerId);
  const rest = cards.filter((card) => card.id !== id);
  if (rest.length === cards.length) return false;
  save(kind, ownerId, rest);
  return true;
}

/** Why the account may not use cards, as a route's answer, or null. */
export const refusal = (account) => {
  if (!account) return localRefusal(account);
  if (!mayUseFeature(account, "characters"))
    return { status: 403, payload: { ok: false, error: cardsOff } };
  return null;
};

const inboxDocument = (ownerId) => ownerDocumentName("card-inbox", ownerId);
const settledSuggestions = (ownerId) => savedDocument(dataDir, inboxDocument(ownerId)) ?? {};
const nameKey = (name) => name.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
const suggestionId = (kind, name) =>
  crypto
    .createHash("sha256")
    .update(`${kind}:${nameKey(name)}`)
    .digest("hex");
const recentImages = (ownerId) => ({
  ownerId,
  status: "done",
  type: "image",
  uploaded: false,
  unlisted: false,
  since: Date.now() - 30 * 24 * 60 * 60 * 1000,
});

function* cardSuggestions(item) {
  const inferred = isCardSource(item) && inferredCards(item.cardSuggestions);
  for (const [kind, { name: noun }] of Object.entries(cardKinds)) {
    const context = item.dream?.cardContext?.[noun] ?? item.resultSet?.context?.[noun];
    const name = context?.name?.trim();
    const description = context?.description?.trim();
    if (
      name &&
      description &&
      name.length <= maxCardName &&
      description.length <= maxCardDescription
    )
      yield { id: suggestionId(kind, name), kind, name, description, provenance: "explicit" };
    else if (inferred?.[noun]) {
      const fields = inferred[noun];
      yield {
        id: suggestionId(kind, fields.name),
        kind,
        ...fields,
        provenance: "inferred",
      };
    }
  }
}

const canSuggestFrom = (item) =>
  item?.id && item.jobId && item.url && filterVisibleGallery([item]).length;

function listSuggestions(ownerId) {
  const seen = new Set(Object.keys(settledSuggestions(ownerId)));
  for (const kind of Object.keys(cardKinds)) {
    for (const card of listCards(kind, ownerId)) seen.add(suggestionId(kind, card.name));
  }
  const suggestions = [];
  const images = recentImages(ownerId);
  for (const [provenance, query] of [
    ["explicit", { withCardContext: true }],
    ["inferred", { withInferredCards: true }],
  ]) {
    for (const item of eachGalleryItem({ ...images, ...query })) {
      const candidates = [...cardSuggestions(item)].filter(
        (candidate) => candidate.provenance === provenance && !seen.has(candidate.id),
      );
      if (!candidates.length || !canSuggestFrom(item)) continue;
      for (const candidate of candidates) {
        seen.add(candidate.id);
        suggestions.push({
          ...candidate,
          source: { id: item.id, thumbnailUrl: item.thumbnailUrl || item.url },
        });
        if (suggestions.length === 30) return suggestions;
      }
    }
  }
  return suggestions;
}

function reviewSuggestion(account, ownerId, { params, body }, action) {
  const missing = {
    status: 404,
    payload: { ok: false, error: "That suggestion is no longer available." },
  };
  if (typeof body?.sourceId !== "string" || !body.sourceId) return missing;
  return runtimeTransaction(dataDir, () => {
    const settled = settledSuggestions(ownerId);
    if (Object.hasOwn(settled, params.id))
      return settled[params.id] === action
        ? { status: 200, payload: { ok: true } }
        : {
            status: 409,
            payload: { ok: false, error: "That suggestion has already been reviewed." },
          };
    const [source] = eachGalleryItem({ ...recentImages(ownerId), ids: [body.sourceId] });
    if (!canSuggestFrom(source)) return missing;
    const suggestion = [...cardSuggestions(source)].find(({ id }) => id === params.id);
    if (!suggestion) return missing;
    // An explicit suggestion may have arrived while the inferred proposal was open.
    if (
      suggestion.provenance === "inferred" &&
      eachGalleryItem({ ...recentImages(ownerId), withCardContext: true }).some(
        (item) =>
          [...cardSuggestions(item)].some(
            ({ id, provenance }) => id === suggestion.id && provenance === "explicit",
          ) && canSuggestFrom(item),
      )
    )
      return missing;
    const { kind } = suggestion;
    const name = typeof body.name === "string" ? body.name : suggestion.name;
    if (action === "accept") {
      const names = new Set([nameKey(name), nameKey(suggestion.name)]);
      const duplicate = listCards(kind, ownerId).some((card) => names.has(nameKey(card.name)));
      if (duplicate)
        throw new CardError(`A ${cardKinds[kind].name} with that name already exists.`);
      createCard(account, kind, {
        name,
        description:
          typeof body.description === "string" ? body.description : suggestion.description,
        referenceIds: [referenceAssetForAccount(account, source.id).id],
      });
    }
    writeRuntimeDocument(dataDir, inboxDocument(ownerId), { ...settled, [params.id]: action });
    return { status: 200, payload: { ok: true } };
  });
}

/**
 * Characters, outfits and scenes: list, create, update and delete the account's cards of each kind
 * at `/api/<kind>` (shared with MCP through directRoute), and record a character's Generate
 * References jobs. All behind the Cards feature (account-policy.js).
 */
export function registerCardRoutes(app) {
  /** `run(account, ownerId, input)` once the account may use cards; CardErrors answer 400. */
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

  route("GET", "/api/card-inbox", (_account, ownerId) => ({
    status: 200,
    payload: { suggestions: listSuggestions(ownerId) },
  }));
  route("POST", "/api/card-inbox/:id/accept", (account, ownerId, input) =>
    reviewSuggestion(account, ownerId, input, "accept"),
  );
  route("POST", "/api/card-inbox/:id/dismiss", (account, ownerId, input) =>
    reviewSuggestion(account, ownerId, input, "dismiss"),
  );

  for (const [kind, { name: noun }] of Object.entries(cardKinds)) {
    const missing = { status: 404, payload: { ok: false, error: `No such ${noun}.` } };
    const reply = (status, account, card) => ({
      status,
      payload: { ok: true, [noun]: shownCard(account, card) },
    });

    route("GET", `/api/${kind}`, (account, ownerId) => ({
      status: 200,
      payload: { [kind]: listCards(kind, ownerId).map((card) => shownCard(account, card)) },
    }));

    route("POST", `/api/${kind}`, (account, _ownerId, { body }) =>
      reply(201, account, createCard(account, kind, body)),
    );

    route("PUT", `/api/${kind}/:id`, (account, _ownerId, { params, body }) => {
      const card = editCard(account, kind, params.id, body);
      return card ? reply(200, account, card) : missing;
    });

    route("PATCH", `/api/${kind}/:id`, (account, ownerId, { params, body }) => {
      const rating = body?.rating;
      if (rating !== null && rating !== "liked" && rating !== "disliked")
        throw new CardError("Choose liked, disliked or null.");
      const cards = listCards(kind, ownerId);
      const index = cards.findIndex((card) => card.id === params.id);
      if (index < 0) return missing;
      const previous = cards[index];
      if ((previous.rating ?? null) === rating) return reply(200, account, previous);
      const { rating: _rating, ...fields } = previous;
      const card = {
        ...fields,
        ...(rating && { rating }),
        updatedAt: new Date().toISOString(),
      };
      save(kind, ownerId, cards.with(index, card));
      return reply(200, account, card);
    });

    route("DELETE", `/api/${kind}/:id`, (_account, ownerId, { params }) =>
      deleteCard(ownerId, kind, params.id) ? { status: 200, payload: { ok: true } } : missing,
    );
  }
}
