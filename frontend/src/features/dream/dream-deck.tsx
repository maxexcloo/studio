import { createEffect, createMemo, Show } from "solid-js";

import type { DreamCard, DreamFeedbackInput, StoreMedia } from "../../api/types.gen";
import { reportError } from "../../queries/client";
import {
  isDecided,
  mediaOf,
  prefetchCards,
  sendVerdict,
  useCards,
  useDreamCount,
} from "../../queries/dream";
import { useProjects } from "../../queries/dream-projects";
import { useQueueJobs } from "../../queries/jobs";
import { useMarks } from "../../queries/media";
import { useModels } from "../../queries/models";
import { LoadingState } from "../../ui/empty";
import { page } from "../shell/pages";
import { axisOf, captionOf, headingOf, sideOf } from "./card";
import type { Sides } from "./corners";
import { deal } from "./deal";
import { Deck, type DeckCard } from "./deck";
import { DeckEmpty } from "./deck-empty";
import { undoLast } from "./deck-head";
import { DEPTH } from "./deck-stack";
import { Details } from "./details";
import { useDeckMenus } from "./menus";
import {
  bringBack,
  clearMembers,
  frontOf,
  deckId,
  dropJudged,
  isOff,
  lastJudged,
  letGo,
  membersOf,
  prefs,
  pushJudged,
  revive,
  revivedOf,
  setFront,
  setMember,
  takeOff,
} from "./state";
import { feedback, member } from "./verdict";

const LOW = 8;

/** What the deck deals: a card, or one result of a card with several, which is judged on its own. */
type Entry = { card: DreamCard; media?: StoreMedia; several: boolean };

/**
 * Dream's deck: its ready cards, judged into Dream's feedback. A card with several results, such as
 * a comparison, deals them one after another, and the last one's verdict sends them all. A verdict
 * takes its card off at once and goes to Studio behind it; the card comes back if Studio refuses.
 */
export function DreamDeck() {
  const cards = useCards(() => prefs.kind);
  // The cards on screen, which keep their places as others arrive.
  let showing: number[] = [];
  const shown = createMemo(() => {
    const dealt = deal(cards.isSuccess ? cards.data : [], revivedOf(prefs.kind), showing).filter(
      (c) => !isOff(c.id),
    );
    showing = dealt.slice(0, DEPTH).map((c) => c.id);
    return dealt;
  });
  const entries = createMemo(() =>
    shown().flatMap((card): Entry[] => {
      const media = mediaOf(card);
      if (media.length < 2) return [{ card, media: media[0], several: false }];
      const judged = membersOf(card.id);
      // A comparison's side picked to show comes first.
      const front = frontOf(card.id);
      return media
        .filter((m) => !judged[m.id])
        .sort((a, b) => Number(b.id === front) - Number(a.id === front))
        .map((m) => ({ card, media: m, several: true }));
    }),
  );
  const models = useModels();
  const projects = useProjects();
  const projectOf = (id?: number) => projects.data.find((p) => p.id === id);
  const contextOf = (m: StoreMedia) => {
    const card = shown().find((c) => mediaOf(c).some((x) => x.id === m.id));
    if (!card) return undefined;
    const parts: string[] = [];
    const project = projectOf(card.projectId);
    if (project) {
      parts.push(`Dream project: ${project.name}`);
      if (project.brief.description) parts.push(`Brief: ${project.brief.description}`);
      if (project.brief.styles) parts.push(`Styles: ${project.brief.styles}`);
      if (project.brief.avoid) parts.push(`Avoid: ${project.brief.avoid}`);
    }
    if (card.notes) parts.push(`Notes: ${card.notes}`);
    if (card.reason) parts.push(`Why shown: ${card.reason}`);
    if (card.question) parts.push(`Question: ${card.question}`);
    return parts.join("\n") || undefined;
  };
  const menus = useDeckMenus(contextOf);
  const marks = useMarks();
  const activeParents = useQueueJobs((list) =>
    list
      .filter((j) => (j.status === "queued" || j.status === "running") && j.parentId)
      .map((j) => j.parentId!)
      .sort((a, b) => a - b),
  );
  const sent = new Set<number>();
  // A new version of the shown card is on its way, so judging waits for it.
  const making = (card?: DreamCard) =>
    !!card &&
    (activeParents.isSuccess ? (activeParents.data ?? []) : []).some((parentId) =>
      mediaOf(card).some((m) => m.id === parentId),
    );
  const idOf = (e: Entry) => deckId(e.card, e.several ? e.media?.id : undefined);
  const deckCard = (e: Entry): DeckCard => ({
    id: idOf(e),
    kind: e.card.kind,
    title: headingOf(e.card, models.data, e.several ? e.media : undefined),
    caption: captionOf(e.card, models.data, e.several ? e.media : undefined),
    media: e.media,
    source: e.card.source,
    // A comparison's base isn't one of its sides, so it offers no Original.
    parent: e.card.axis ? undefined : e.card.parent,
    sides: e.card.axis && e.media ? sidesOf(e.card, e.media) : undefined,
  });
  const sidesOf = (card: DreamCard, shown: StoreMedia): Sides => {
    const all = mediaOf(card);
    const judged = membersOf(card.id);
    const labels = all.map((m, i) => sideOf(card, m, models.data) || `Side ${i + 1}`);
    return {
      question: card.question,
      axis: axisOf(card)!,
      // Two sides never read the same.
      all: all.map((m, i) => ({
        label: labels.indexOf(labels[i]!) === i ? labels[i]! : `${labels[i]} (${i + 1})`,
        judged: !!judged[m.id],
      })),
      shown: all.findIndex((m) => m.id === shown.id),
      pick: (i) => setFront(card.id, all[i]!.id),
    };
  };
  const deck = createMemo(() => entries().map(deckCard));
  const entryOf = (card: DeckCard) => entries().find((e) => idOf(e) === card.id);
  // Only while Dream shows; mounted ahead and hidden, it fetches nothing ahead.
  createEffect(() => shown().slice(1, page() === "dream" ? 7 : 1), prefetchCards);
  // Studio sends the newest 20 ready cards; when they run out while it still counts some, fetch on,
  // once per count, so a count the feed can't meet never loops.
  const count = useDreamCount();
  createEffect(
    () =>
      cards.isSuccess && !shown().length && count.data[prefs.kind].ready ? count.data.asOf : 0,
    (at) => {
      if (at) void cards.refetch();
    },
  );

  const send = (dream: DreamCard, verdict: DreamFeedbackInput) => {
    takeOff(dream.id, true);
    letGo(dream.id);
    sendVerdict(dream, verdict).then(
      // Studio sends the newest 20 ready cards, so a deck running low asks for the next ones.
      () => shown().length < LOW && void cards.refetch(),
      (error: unknown) => {
        // Decided elsewhere already, it stays off with nothing to undo.
        if (!isDecided(error)) {
          bringBack(dream);
          takeOff(dream.id, false);
          reportError(error);
        }
        dropJudged(dream);
        clearMembers(dream.id);
      },
    );
  };
  // Gated on a flag rather than on the cards, so a refetch never remounts the deck under the finger.
  return (
    <Deck
      cards={deck()}
      empty={
        <Show when={cards.isSuccess} fallback={<LoadingState label="Loading Dream" />}>
          <DeckEmpty />
        </Show>
      }
      hold={making(entries()[0]?.card)}
      menus={menus}
      onShown={(m) => {
        if (m.viewedAt || sent.has(m.id)) return;
        sent.add(m.id);
        void marks.mutate({ id: m.id, marks: { viewed: true } });
      }}
      active={page() === "dream"}
      canUndo={!!lastJudged(prefs.kind)}
      onUndo={undoLast}
      revive={revive}
      onJudge={(card, action, { liked, reason }) => {
        const e = entryOf(card);
        if (!e) return;
        if (!e.several || !e.media) {
          pushJudged({ card: e.card, liked });
          return send(e.card, feedback(action, liked, reason));
        }
        const choice = member(action, liked, reason);
        const members = { ...membersOf(e.card.id), [e.media.id]: choice };
        setMember(e.card.id, e.media.id, choice);
        pushJudged({ card: e.card, liked, media: e.media.id });
        if (mediaOf(e.card).every((m) => members[m.id]))
          send(e.card, { action: "members", members });
      }}
      details={(p) => (
        <Show when={entryOf(p.card)}>
          {(e) => (
            <Details
              open={p.open}
              onOpenChange={p.onOpenChange}
              card={e().card}
              media={p.media}
              project={projectOf(e().card.projectId)}
              onReport={p.onReport}
            />
          )}
        </Show>
      )}
    />
  );
}
