import { createSignal } from "solid-js";

import type { DreamCard } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import type { DreamKind } from "../../queries/dream";
import type { Member } from "./verdict";

/** The deck's kind and the video mute choice, remembered across visits. */
export const [prefs, savePrefs] = persisted("dream", { kind: "image" as DreamKind, muted: false });

/** Whether the empty deck is offering Resume, so the toolbar doesn't offer it too. */
export const [resumeInDeck, setResumeInDeck] = createSignal(false, { ownedWrite: true });

/**
 * A judged card, or one result of a card with several, with what the deck showed of it, so Undo
 * puts it back as it was.
 */
type Judgement = { card: DreamCard; liked: boolean; media?: number };

/**
 * The deck's id for a card, or for one result of a card with several, which the deck deals as a
 * card of its own: the result's id negated, so it never matches a card's.
 */
export const deckId = (card: DreamCard, media?: number) => (media === undefined ? card.id : -media);

/**
 * Each card with several results: its results judged so far, by media id, until the last sends them
 * all as one verdict.
 */
const [members, setMembers] = createSignal<Record<number, Record<number, Member>>>({});
export const membersOf = (card: number) => members()[card] ?? {};
export const setMember = (card: number, media: number, choice?: Member) =>
  setMembers((all) => {
    const { [media]: _, ...rest } = all[card] ?? {};
    return { ...all, [card]: choice ? { ...rest, [media]: choice } : rest };
  });
export const clearMembers = (card: number) => setMembers(({ [card]: _, ...rest }) => rest);

/** Each comparison's side picked to show, by media id, until it is judged. */
const [fronts, setFronts] = createSignal<Record<number, number>>({});
export const frontOf = (card: number) => fronts()[card];
export const setFront = (card: number, media: number) =>
  setFronts((all) => ({ ...all, [card]: media }));

/** Judged cards per kind, newest last, so Undo works through the session even on an empty deck. */
const [judged, setJudged] = createSignal<Record<DreamKind, Judgement[]>>({ image: [], video: [] });
export const lastJudged = (kind: DreamKind) => judged()[kind].at(-1);
export const pushJudged = (j: Judgement) =>
  setJudged((all) => ({ ...all, [j.card.kind]: [...all[j.card.kind as DreamKind], j] }));
export const dropJudged = (card: DreamCard) =>
  setJudged((all) => ({
    ...all,
    [card.kind]: all[card.kind as DreamKind].filter((j) => j.card.id !== card.id),
  }));
export const popJudged = (kind: DreamKind) =>
  setJudged((all) => ({ ...all, [kind]: all[kind].slice(0, -1) }));

/**
 * Cards judged this session, which leave the deck at once whatever the cached cards still hold, and
 * come back on Undo or when Studio refuses the verdict.
 */
const [off, setOff] = createSignal<ReadonlySet<number>>(new Set());
export const isOff = (id: number) => off().has(id);
export const takeOff = (id: number, gone: boolean) =>
  setOff((ids) => {
    const next = new Set(ids);
    if (gone) next.add(id);
    else next.delete(id);
    return next;
  });

/** Cards Undo brought back this session, the latest first, which the deck deals on top until judged again. */
const [revived, setRevived] = createSignal<DreamCard[]>([]);
export const revivedOf = (kind: DreamKind) => revived().filter((c) => c.kind === kind);
export const bringBack = (card: DreamCard) =>
  setRevived((all) => [card, ...all.filter((c) => c.id !== card.id)]);
export const letGo = (id: number) => setRevived((all) => all.filter((c) => c.id !== id));

/** The undone card's view, taken by the deck when the card comes back on top. */
let undone: Judgement | undefined;
export const reviveLater = (j: Judgement) => (undone = j);
export const revive = (id: number) => {
  const j = undone && deckId(undone.card, undone.media) === id ? undone : undefined;
  undone = undefined;
  return j;
};

export const [settingsOpen, setSettingsOpen] = createSignal(false);
export const [statusOpen, setStatusOpen] = createSignal(false);
export const [discardsOpen, setDiscardsOpen] = createSignal(false);
