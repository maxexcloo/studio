import { createSignal } from "solid-js";

import type { DreamCard } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import type { DeckView } from "../../queries/dream";
import type { Member, Reason } from "./verdict";

/** What the deck shows, remembered across visits: both kinds, any source, model and project, mixed. */
export const [prefs, savePrefs] = persisted<DeckView>("dream:deck", {
  kind: "",
  source: "",
  model: "",
  project: "",
  sort: "mixed",
});

/** Whether a card is one the deck shows now. */
export const fits = (card: DreamCard) =>
  (!prefs.kind || card.kind === prefs.kind) &&
  (!prefs.source || card.sourceGroup === prefs.source) &&
  (!prefs.model || !!card.jobs?.some((j) => j.model === prefs.model)) &&
  (!prefs.project || String(card.projectId) === prefs.project);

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
const [memberReasons, setMemberReasons] = createSignal<Record<number, Record<number, Reason>>>({});
export const membersOf = (card: number) => members()[card] ?? {};
export const memberReasonsOf = (card: number) => memberReasons()[card] ?? {};
export const setMember = (card: number, media: number, choice?: Member, reason?: Reason) => {
  setMembers((all) => {
    const { [media]: _, ...rest } = all[card] ?? {};
    return { ...all, [card]: choice ? { ...rest, [media]: choice } : rest };
  });
  setMemberReasons((all) => {
    const { [media]: _, ...rest } = all[card] ?? {};
    return { ...all, [card]: choice && reason ? { ...rest, [media]: reason } : rest };
  });
};
export const clearMembers = (card: number) => {
  setMembers(({ [card]: _, ...rest }) => rest);
  setMemberReasons(({ [card]: _, ...rest }) => rest);
};

/** Each comparison's side picked to show, by media id, until it is judged. */
const [fronts, setFronts] = createSignal<Record<number, number>>({});
export const frontOf = (card: number) => fronts()[card];
export const setFront = (card: number, media: number) =>
  setFronts((all) => ({ ...all, [card]: media }));

/** Judged cards, newest last, so Undo works through the session even on an empty deck. */
const [judged, setJudged] = createSignal<Judgement[]>([]);
/** The latest judged card the deck shows now. */
export const lastJudged = () => judged().findLast((j) => fits(j.card));
export const pushJudged = (j: Judgement) => setJudged((all) => [...all, j]);
export const dropJudged = (card: DreamCard) =>
  setJudged((all) => all.filter((j) => j.card.id !== card.id));
export const popJudged = (j: Judgement) => setJudged((all) => all.filter((x) => x !== j));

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
export const revivedShown = () => revived().filter(fits);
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
