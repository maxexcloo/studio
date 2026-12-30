import { createSignal } from "solid-js";

import type { DreamCard, DreamFeedbackInput } from "../../api/types.gen";
import { onAccountReset } from "../../lib/account-reset";
import type { DeckView } from "../../queries/dream";
import { prefs } from "./deck-prefs";

export type Verdict = "accept" | "dislike" | "like";
/** Not My Taste teaches Dream; Too Similar and Glitch only discard. */
export const REASONS = { glitch: "Glitch", taste: "Not My Taste", similar: "Too Similar" };
export type Reason = keyof typeof REASONS;
/** What a verdict sends: Dislike dislikes the result, Like likes it, and Accept keeps it, liked if it was double-tapped. */
export function feedback(verdict: Verdict, liked: boolean, reason?: Reason): DreamFeedbackInput {
  if (verdict === "dislike") return { action: "dislike", reason };
  return { action: verdict === "like" || liked ? "like" : "keep" };
}

type Member = "dislike" | "keep" | "like" | "pass";
/**
 * What a verdict says of one result of a card with several, sent with the others once all are
 * judged: as `feedback`, but Too Similar and Glitch pass the result without disliking it.
 */
export function member(verdict: Verdict, liked: boolean, reason?: Reason): Member {
  if (verdict === "dislike")
    return reason === "similar" || reason === "glitch" ? "pass" : "dislike";
  return verdict === "like" || liked ? "like" : "keep";
}

/** The deck's filters, all off. */
export const NO_FILTERS = {
  aspect: "",
  family: "",
  format: "",
  length: "",
  lora: "",
  source: "",
  model: "",
  project: "",
} as const;

/** Ready cards of a kind (`""` both), never fewer than its Morning Picks, which are among them. */
export const withPicks = (ready: number, picks: DreamCard[], kind: DeckView["kind"]) =>
  Math.max(ready, picks.filter((c) => !kind || c.kind === kind).length);

/** How many filters narrow the deck beyond kind and sort. */
export const activeFilters = (p: DeckView) =>
  [p.aspect, p.family, p.format, p.length, p.lora, p.source, p.model, p.project].filter(Boolean)
    .length;

const mediaMatchesAspect = (w: number, h: number, aspect: string) => {
  if (w <= 0 || h <= 0) return false;
  if (aspect === "landscape") return w * 100 > h * 103;
  if (aspect === "portrait") return h * 100 > w * 103;
  if (aspect === "square") return w * 100 <= h * 103 && h * 100 <= w * 103;
  return true;
};

const mediaMatchesLength = (kind: string, duration: number, length: string) => {
  if (kind !== "video" || duration <= 0) return false;
  if (length === "short") return duration <= 6.5;
  if (length === "medium") return duration > 6.5 && duration <= 11;
  if (length === "long") return duration > 11 && duration <= 19;
  if (length === "extended") return duration > 19;
  return true;
};

/** Whether a card is one the deck shows now. */
export const fits = (card: DreamCard) => {
  const media = (card.jobs ?? []).flatMap((j) => j.media ?? []);
  return (
    card.status === "ready" &&
    (!prefs.kind || card.kind === prefs.kind) &&
    (!prefs.format || (card.format === prefs.format && !card.character)) &&
    (!prefs.source || card.sourceGroup === prefs.source) &&
    (!prefs.family || !!card.jobs?.some((j) => j.family === prefs.family)) &&
    (!prefs.model || !!card.jobs?.some((j) => j.model === prefs.model)) &&
    (!prefs.project || String(card.projectId) === prefs.project) &&
    (!prefs.lora || media.some((m) => m.settings?.loras?.some((l) => l.name === prefs.lora))) &&
    (!prefs.aspect || media.some((m) => mediaMatchesAspect(m.width, m.height, prefs.aspect))) &&
    (!prefs.length || media.some((m) => mediaMatchesLength(m.kind, m.duration, prefs.length)))
  );
};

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
/** The latest judged of these cards, whatever the deck shows. */
export const lastJudgedOf = (ids: number[]) => judged().findLast((j) => ids.includes(j.card.id));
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
onAccountReset(() => {
  undone = undefined;
  setFronts({});
  setJudged([]);
  setMemberReasons({});
  setMembers({});
  setOff(new Set<number>());
  setRevived([]);
});
export const revive = (id: number) => {
  const j = undone && deckId(undone.card, undone.media) === id ? undone : undefined;
  undone = undefined;
  return j;
};
