import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";

import {
  type Card,
  type CardKind,
  type CardRating,
  type Character,
  type CharacterTrait,
  type CharacterView,
  type Scene,
  type SheetRole,
  cardKinds,
  characterLead,
  identitySlot,
  withCharacter,
} from "../../../../shared/characters";
import { api, post } from "../../api";
import type { Profile, ReferenceAsset } from "../../types";
import { defaultProfile, modelsQuery } from "../generation/GenerationProvider";
import { runReferenceSlots, splitReferenceSlots } from "../generation/payload";
import { queueQuery } from "../generation/Queue";
import { nextReferenceTarget, placeReference, referenceKey } from "../generation/references";
import { type CardParts, rememberCard, removeCharacter } from "./cardParts";

/** A card as `/api/characters` lists it: its images that still exist, as reference assets. */
export interface CharacterCard extends Omit<Character, "sheet" | "portrait"> {
  references: ReferenceAsset[];
  missing: number;
  /** The portrait a chat queued for a new card, until it becomes its first image. */
  portrait?: { jobId: string; status: "making" | "failed" };
  /** Make Sheet's sheet: its views by role once made (backend/cards.js shownSheet). */
  sheet?: {
    jobId: string;
    at: string;
    status: "making" | "done" | "failed";
    error?: string;
    panels: (ReferenceAsset & { role: SheetRole })[];
  };
}
interface CharacterFields extends Partial<Record<CharacterTrait, string>> {
  name: string;
  description: string;
  age?: number;
  referenceIds?: string[];
  views?: Character["views"];
}

export const charactersQuery = queryOptions({
  queryKey: ["characters"],
  queryFn: async () => (await api<{ characters: CharacterCard[] }>("/api/characters")).characters,
  // Follows portraits and sheets until each has finished.
  refetchInterval: (query) =>
    query.state.data?.some(
      (card) => card.sheet?.status === "making" || card.portrait?.status === "making",
    )
      ? 5000
      : false,
});

export function deleteCard(kind: CardKind, id: string) {
  return api(`/api/${kind}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function saveCardRating(kind: CardKind, id: string, rating: CardRating | null) {
  const result = await api<Record<string, Card>>(`/api/${kind}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ rating }),
  });
  return result[cardKinds[kind].name];
}

/** Saves a new card, or `id`'s changes, and refreshes the list. */
export function useSaveCharacter(id?: string) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: async (fields: CharacterFields) =>
      (
        await api<{ character: CharacterCard }>(
          id ? `/api/characters/${encodeURIComponent(id)}` : "/api/characters",
          { method: id ? "PUT" : "POST", body: JSON.stringify(fields) },
        )
      ).character,
    onSuccess: () => client.invalidateQueries({ queryKey: charactersQuery.queryKey }),
  });
}

/**
 * Generate References: saves the card as typed (new without `id`) and queues candidates drawn from
 * its description on the account's default image model as one comparison, whose pick joins its
 * images (backend/card-references.js). Answers the comparison's id.
 */
export function useGenerateReferences(kind: CardKind, id?: string) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: async (
      fields: CharacterFields & { referenceIds: string[]; view?: CharacterView },
    ) => {
      const profile = defaultProfile(await client.fetchQuery(modelsQuery), "image");
      if (!profile) throw new Error("No image model is available.");
      const made = await post<{ comparison: { id: string } }>(`/api/${kind}/references`, {
        ...fields,
        ...(id ? { id } : {}),
        profileId: profile.id,
      });
      return made.comparison.id;
    },
    onSuccess: () => {
      for (const queryKey of [[kind], queueQuery.queryKey, ["comparisons"]])
        void client.invalidateQueries({ queryKey });
    },
  });
}

/** Make Sheet: queues the card's sheet, which the card then follows (backend/character-sheets.js). */
export function useMakeSheet() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (card: CharacterCard) =>
      post<{ jobId: string; profile: string }>(
        `/api/characters/${encodeURIComponent(card.id)}/sheet`,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: charactersQuery.queryKey });
      void client.invalidateQueries({ queryKey: queueQuery.queryKey });
    },
  });
}

/** Whether the card is in use: some of its images placed and its lead in the prompt. */
export function characterApplied(
  card: CharacterCard,
  references: ReferenceAsset[],
  prompt: string,
  parts?: CardParts,
) {
  const previous = parts?.[card.id];
  if (
    !previous ||
    previous.text !== characterLead(card.description) ||
    JSON.stringify(previous.cardReferenceIds) !==
      JSON.stringify(card.references.map((asset) => asset.id))
  )
    return false;
  const ids = new Set(card.references.map((asset) => asset.id));
  return (
    references.some(
      ({ id }) =>
        ids.has(id) && (!previous.selectedReferenceId || previous.selectedReferenceId === id),
    ) && prompt.includes(characterLead(card.description))
  );
}

export interface CharacterPlacementContext {
  references: ReferenceAsset[];
  prompt: string;
  parts?: CardParts;
  profile?: Profile;
  editor?: Profile;
}

/** Plans the exact draft change to show before replacing a reference or changing models. */
export function planCharacterPlacement(
  card: CharacterCard,
  { references, prompt, parts, profile, editor }: CharacterPlacementContext,
  id?: string,
) {
  const requested = id ?? parts?.[card.id]?.selectedReferenceId;
  const asset = card.references.find((image) => image.id === requested) || card.references[0];
  const { references: remaining, prompt: base } = removeCharacter(card, references, prompt, parts);
  const nextProfile = editor || profile;
  const slots = runReferenceSlots(nextProfile);
  const existing = splitReferenceSlots(remaining, slots).placed.find((ref) => ref.id === asset?.id);
  const identity = nextProfile && identitySlot(nextProfile);
  const target =
    asset && slots.length && !existing
      ? nextReferenceTarget(remaining, nextProfile, identity ? { slot: identity } : null)
      : null;
  const next =
    asset && target
      ? placeReference(remaining, { ...asset, slot: undefined }, nextProfile, target)
      : remaining;
  const { placed, unused } = splitReferenceSlots(next, slots);
  const contains = (images: ReferenceAsset[], reference: ReferenceAsset) =>
    images.some((image) => referenceKey(image) === referenceKey(reference));
  const selected = placed.find((ref) => ref.id === asset?.id);
  const replaced = remaining.filter((ref) => !contains(next, ref));
  const previous = splitReferenceSlots(remaining, runReferenceSlots(profile)).placed;
  const unplaced = editor ? unused.filter((ref) => contains(previous, ref)) : [];
  const nextPrompt = withCharacter(base, card.description);
  const cardParts = rememberCard(parts, "characters", card, prompt, nextPrompt, {
    before: remaining,
    after: next,
  });
  if (selected && cardParts?.[card.id]) cardParts[card.id].selectedReferenceId = selected.id;
  return {
    asset,
    selected,
    slot: slots.find(({ id }) => id === selected?.slot),
    replaced,
    unplaced,
    profile: editor,
    references: next,
    prompt: nextPrompt,
    cardParts,
  };
}

/** An outfit or scene card as `/api/<kind>` lists it (backend/cards.js); only a scene has a layout and angles. */
export interface PromptCard extends Omit<Scene, "referenceIds"> {
  references: ReferenceAsset[];
}
export type PromptCardKind = "outfits" | "scenes";

export const promptCardsQuery = (kind: PromptCardKind) =>
  queryOptions({
    queryKey: [kind],
    queryFn: async () => (await api<Record<PromptCardKind, PromptCard[]>>(`/api/${kind}`))[kind],
  });

/** Saves a new outfit or scene, or `id`'s changes, and refreshes its list. */
export function useSavePromptCard(kind: PromptCardKind, id?: string) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: (fields: { name: string; description: string; referenceIds: string[] }) =>
      api(id ? `/api/${kind}/${encodeURIComponent(id)}` : `/api/${kind}`, {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(fields),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: [kind] }),
  });
}
