import { randomInt } from "node:crypto";

import {
  activeCharacterViewCandidates,
  cardKinds,
  characterProfiles,
  characterViews,
  editsReferences,
  identitySlot,
  referenceCandidates,
  referencePrompt,
  reservedCharacterViews,
} from "../shared/characters.ts";
import {
  CardError,
  checkRoom,
  cleanCard,
  createCard,
  editCard,
  listCards,
  refusal,
  shownCard,
} from "./cards.js";
import { directRoute } from "./domain/direct-route.ts";
import { storedChatRecord } from "./gallery/records.js";
import { referenceExistsForAccount } from "./references.js";
import { validateReferenceSlots } from "./validation.js";

function fits(profile, references) {
  if (!references.length && profile.capabilities?.startImageRequired) return false;
  try {
    validateReferenceSlots(references, profile);
    return true;
  } catch {
    return false;
  }
}

function viewReference(profile, assetId) {
  const identity = identitySlot(profile);
  const plain = editsReferences(profile)
    ? (profile.mediaInputs || []).filter((slot) => !slot.role || slot.role === "reference")
    : [];
  for (const slot of [identity, ...plain.map((slot) => slot.id)]) {
    if (!slot) continue;
    const references = [{ assetId, slot }];
    if (fits(profile, references)) return references;
  }
}

/**
 * Generate References: a card's candidates drawn from its name and description (shared/characters.ts
 * referencePrompt) as one comparison, each with its own seed, on the image profile the caller
 * chose. The card is saved as sent and waits on the comparison (`candidates`), whose pick joins its
 * images (cards.js addPickedReference). `profiles(account)` are the profiles the account may use;
 * `queue` is domain/compare.ts's.
 */
export function registerCardReferenceRoutes(app, { profiles, queue }) {
  for (const [kind, { name: noun, images }] of Object.entries(cardKinds)) {
    directRoute(app, "POST", `/api/${kind}/references`, async (account, { body }) => {
      const refused = refusal(account);
      if (refused) return refused;
      const ownerId = account?.userId || "";
      const id = typeof body?.id === "string" ? body.id : "";
      try {
        const view = body?.view;
        if (view !== undefined && (kind !== "characters" || !characterViews.includes(view)))
          throw new CardError("Choose a character view.");
        const previous = id && listCards(kind, ownerId).find((card) => card.id === id);
        if (id && !previous)
          return { status: 404, payload: { ok: false, error: `No such ${noun}.` } };
        const { description, referenceIds, views } = cleanCard(kind, account, body, true, previous);
        if (!description) throw new CardError(`Describe the ${noun} to draw it.`);
        if (!id) checkRoom(kind, ownerId);
        const pending = activeCharacterViewCandidates(previous, views);
        if (view) pending[view] = true;
        if (
          kind === "characters" &&
          referenceIds.length + reservedCharacterViews(views, pending) + Number(!view) > images.max
        )
          throw new CardError("Leave an image slot open for each view awaiting approval.");
        const ready = (await profiles(account)).filter(
          (each) => each.kind === "image" && each.ready !== false,
        );
        const preferred = ready.find((each) => each.id === body?.profileId);
        if (!preferred) throw new CardError("Choose a ready image model.");
        const anchor =
          view &&
          ["portrait", view, ...characterViews]
            .map((role) => previous?.views?.[role])
            .find((id) => referenceIds.includes(id) && referenceExistsForAccount(account, id));
        const anchored = anchor
          ? [preferred, ...characterProfiles(ready.filter((each) => each !== preferred))]
              .map((profile) => ({ profile, references: viewReference(profile, anchor) }))
              .find(({ references }) => references)
          : undefined;
        const profile = anchor
          ? anchored?.profile
          : view
            ? [preferred, ...ready].find((each) => fits(each, []))
            : preferred;
        if (!profile)
          throw new CardError(
            anchor
              ? "No ready image model accepts this character reference on its own."
              : "A first view needs a ready image model that can run without a reference.",
          );
        const referenceAssets = anchored?.references || [];
        const chat = storedChatRecord(body?.chat);
        const input = {
          ...profile.defaults,
          kind: "image",
          profileId: profile.id,
          ...(profile.backend ? { profileBackend: profile.backend } : {}),
          model: profile.model,
          workflow: profile.workflow,
          loras: [],
          referenceAssets,
          prompt: referencePrompt(kind, description, view, Boolean(anchored)),
          negative: "",
          count: 1,
          ...(chat ? { chat } : {}),
        };
        const queued = await queue(
          account,
          {
            variants: Array.from({ length: referenceCandidates }, () => {
              const seed = String(randomInt(2 ** 32));
              return { label: `Seed ${seed}`, input: { ...input, seed } };
            }),
          },
          Boolean(anchored),
        );
        if (queued.status >= 400) return queued;
        const comparison = queued.payload;
        const card = id
          ? editCard(account, kind, id, body, comparison.id, view)
          : createCard(account, kind, body, comparison.id, view);
        if (!card) return { status: 404, payload: { ok: false, error: `No such ${noun}.` } };
        return {
          status: 201,
          payload: {
            ok: true,
            [noun]: shownCard(account, card),
            comparison,
            profile: { id: profile.id, label: profile.label || profile.id },
          },
        };
      } catch (error) {
        if (!(error instanceof CardError)) throw error;
        return { status: error.status, payload: { ok: false, error: error.message } };
      }
    });
  }
}
