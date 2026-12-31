import { createEffect, createMemo, onCleanup, Show, untrack } from "solid-js";

import type { DreamCard, DreamFeedbackInput, StoreMedia } from "../../../api/types.gen";
import { page } from "../../../app/pages/pages";
import { useOverViewer } from "../../../app/viewer/over";
import { lastShown, setKeeping, setLastShown, setSideNames } from "../../../app/viewer/viewer-link";
import { named } from "../../../data/models/models";
import { useLoraTitles } from "../../../queries/library/library";
import { useMarks } from "../../../queries/media/media";
import { useModelName } from "../../../queries/models/models";
import { useProjects } from "../../../queries/plugins/projects";
import { DEPTH } from "../../../ui/deck/deck-stack";
import { LoadingState } from "../../../ui/marks/empty";
import { mediaLoraNames } from "../../items/facts/facts";
import { ReviewDetails } from "../../viewer/details/review-details";
import { mediaCaption, titleOf } from "../deck/caption";
import { loadAhead } from "../deck/clip-ahead";
import type { Sides } from "../deck/corners";
import { Deck, type DeckCard } from "../deck/deck";
import { useDeckMenus } from "../deck/menus";
import { feedback, member } from "../deck/verdict";
import {
  cardGone,
  mediaOf,
  prefetchCards,
  sendVerdict,
  useCards,
  useDreamCount,
} from "../queries/deck";
import {
  axisOf,
  captionOf,
  hasSides,
  headingOf,
  idsOf,
  lorasOf,
  picturesOf,
  sideDetail,
  sideLabelOf,
  sideLabels,
} from "./card";
import { deal } from "./deal";
import { DeckEmpty, readyOf } from "./deck-empty";
import { takeCard, undoLast } from "./deck-head";
import { prefs } from "./deck-prefs";
import { Details } from "./details";
import { useMaking } from "./making";
import {
  deckId,
  fits,
  frontOf,
  isOff,
  lastJudged,
  memberReasonsOf,
  membersOf,
  pushJudged,
  revive,
  revivedShown,
  setFront,
  setMember,
} from "./state";

const LOW = 8;

/** What the deck deals: a card, or one result of a card with several, which is judged on its own; a character is judged whole. */
type Entry = { card: DreamCard; media?: StoreMedia; several: boolean };

/**
 * Dream's deck: its ready cards, judged into Dream's feedback. A card with several results, such as
 * a comparison, deals them one after another, and the last one's verdict sends them all. A verdict
 * takes its card off at once and goes to Studio behind it; the card comes back if Studio refuses.
 */
export function DreamDeck() {
  const cards = useCards(() => prefs);
  // The cards on screen, which keep their places as others arrive and stay until they are judged.
  // Changing sort or reshuffling Mixed drops the pinned cards so the new order takes effect at once.
  let showing: DreamCard[] = [];
  let order = "";
  const shown = createMemo(() => {
    const nextOrder = `${prefs.sort}:${prefs.sort === "mixed" ? prefs.seed : ""}`;
    if (nextOrder !== order) {
      showing = [];
      order = nextOrder;
    }
    const dealt = deal(
      cards.isSuccess ? cards.data : [],
      revivedShown(),
      showing.filter(fits),
      prefs.sort,
      cardGone,
    ).filter((c) => !isOff(c.id));
    if (cards.isSuccess) showing = dealt.slice(0, DEPTH);
    return dealt;
  });
  const entries = createMemo(() =>
    shown().flatMap((card): Entry[] => {
      const media = mediaOf(card);
      if (card.character || media.length < 2)
        return [{ card, media: card.character ? undefined : media[0], several: false }];
      const judged = membersOf(card.id);
      // A comparison's side picked to show comes first.
      const front = frontOf(card.id);
      return media
        .filter((m) => !judged[m.id])
        .sort((a, b) => Number(b.id === front) - Number(a.id === front))
        .map((m) => ({ card, media: m, several: true }));
    }),
  );
  const modelName = useModelName();
  const loraTitle = useLoraTitles();
  const projects = useProjects();
  const projectOf = (id?: number) =>
    projects.isSuccess ? projects.data.find((p) => p.id === id) : undefined;
  // Taking a result to the composer accepts its card.
  let accept = () => {},
    liked = () => false,
    like: (items: StoreMedia[]) => void = () => {};
  const menus = useDeckMenus({ onCompose: () => accept(), onLike: (items) => like(items) });
  const marks = useMarks();
  const sent = new Set<number>();
  const making = useMaking();
  const idOf = (e: Entry) => deckId(e.card, e.several ? e.media?.id : undefined);
  const deckCard = (e: Entry): DeckCard => {
    const who = e.card.character;
    if (who)
      return {
        id: idOf(e),
        kind: e.card.kind,
        title: who.name,
        caption: who.appearance,
        loras: "",
        source: e.card.source,
        pictures: picturesOf(e.card),
        ids: idsOf(e.card),
      };
    // A comparison's base isn't one of its sides, so it offers no Original.
    const parent = e.card.axis ? undefined : e.card.parent;
    return {
      id: idOf(e),
      kind: e.card.kind,
      title: headingOf(e.card, modelName, loraTitle, e.several ? e.media : undefined),
      caption: captionOf(e.card, modelName, loraTitle, e.media, e.several),
      loras: lorasOf(e.card, modelName, loraTitle, e.media, e.several),
      media: e.media,
      ids: idsOf(e.card),
      source: e.card.source,
      parent,
      parentTitle: parent ? parent.title || titleOf(parent) : undefined,
      parentCaption: parent
        ? mediaCaption(
            parent,
            modelName(parent.model) || named(parent.model, parent.modelName) || "",
          )
        : undefined,
      parentLoras: parent && mediaLoraNames(parent, loraTitle).join(" · "),
      sides: e.several && e.media && hasSides(e.card) ? sidesOf(e.card, e.media) : undefined,
    };
  };
  const sidesOf = (card: DreamCard, shown: StoreMedia): Sides => {
    const all = mediaOf(card);
    const judged = membersOf(card.id);
    const labels = sideLabels(card, modelName, loraTitle);
    return {
      question: card.question || (card.axis ? undefined : "Which take?"),
      axis: axisOf(card)!,
      all: all.map((m, i) => ({
        label: labels[i]!,
        detail: sideDetail(card, m, labels[i]!, modelName, loraTitle),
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
  // The next card's clip loads itself, so these are the ones after it.
  createEffect(
    () =>
      entries()
        .slice(2, page() === "dream" ? 5 : 2)
        .flatMap((e) => (e.media?.kind === "video" ? [e.media] : [])),
    (clips) => void loadAhead(clips),
  );
  // Studio sends the newest 20 ready cards; when they run out while it still counts some, fetch on,
  // once per count, so a count the feed can't meet never loops.
  const count = useDreamCount();
  createEffect(
    () => (cards.isSuccess && !shown().length && readyOf(count.data) ? count.data.asOf : 0),
    (at) => {
      if (at) void cards.refetch();
    },
  );

  const send = (dream: DreamCard, verdict: DreamFeedbackInput) => {
    const taken = takeCard(dream, sendVerdict(dream, verdict));
    // Studio sends the newest 20 ready cards, so a deck running low asks for the next ones.
    void taken.then((sent) => sent && shown().length < LOW && void cards.refetch());
    return taken;
  };
  // The cards accepted by collecting a result, by result, as they have left the deck by the next press.
  const collected = new Map<number, { card: DreamCard; sent: Promise<boolean> }>();
  /** Accepts a card for one of its results: any not judged yet are kept with it. */
  const collect = (card: DreamCard, id: number) => () => {
    const [top] = entries(),
      marked = top?.card.id === card.id && (!top.several || top.media?.id === id) && liked();
    const media = mediaOf(card),
      reasons = memberReasonsOf(card.id);
    const choices = { ...membersOf(card.id), [id]: member("accept", marked) };
    pushJudged({ card, liked: marked });
    const sent = send(
      card,
      card.character || media.length < 2
        ? feedback("accept", marked)
        : {
            action: "members",
            members: Object.fromEntries(media.map((m) => [m.id, choices[m.id] ?? "keep"])),
            ...(Object.keys(reasons).length ? { reasons } : {}),
          },
      // One decided elsewhere has left the deck too, and may already be kept.
    ).then((ok) => ok || isOff(card.id));
    for (const m of media) collected.set(m.id, { card, sent });
    return sent;
  };
  const keep = (id: number) => {
    const card = shown().find((c) => mediaOf(c).some((m) => m.id === id));
    // A verdict waits while a new version of the card is made.
    if (card) return making(card) ? undefined : collect(card, id);
    const was = collected.get(id);
    return was && isOff(was.card.id) ? () => was.sent : undefined;
  };
  setKeeping(() => keep);
  onCleanup(() => setKeeping());
  // One collected from its viewer has left the deck, but keeps its name there.
  const sideName = (id: number) => {
    const card =
      shown().find((c) => mediaOf(c).some((m) => m.id === id)) ?? collected.get(id)?.card;
    const media = card && hasSides(card) && mediaOf(card).find((m) => m.id === id);
    return media ? sideLabelOf(card, media, modelName, loraTitle) : undefined;
  };
  setSideNames(() => sideName);
  onCleanup(() => setSideNames());
  // Once a viewer over the deck closes, the card shows the result it was on, if that waits to be judged.
  const overViewer = useOverViewer();
  createEffect(
    () => (overViewer() ? undefined : lastShown()),
    (last) => {
      if (!last?.from.startsWith("/dream")) return;
      setLastShown(undefined);
      const waiting = untrack(entries).filter((e, _, [top]) => e.card === top!.card && e.several);
      if (waiting.some((e) => e.media!.id === last.id)) setFront(waiting[0]!.card.id, last.id);
    },
  );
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
      control={(c) => ({ accept, liked, like } = c)}
      menus={menus}
      onShown={(m) => {
        if (m.viewedAt || sent.has(m.id)) return;
        sent.add(m.id);
        void marks.mutate({ id: m.id, marks: { viewed: true } });
      }}
      active={page() === "dream"}
      canUndo={!!lastJudged()}
      onUndo={() => undoLast()}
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
        const reasons = {
          ...memberReasonsOf(e.card.id),
          ...(reason ? { [e.media.id]: reason } : {}),
        };
        setMember(e.card.id, e.media.id, choice, reason);
        pushJudged({ card: e.card, liked, media: e.media.id });
        if (mediaOf(e.card).every((m) => members[m.id]))
          send(e.card, {
            action: "members",
            members,
            ...(Object.keys(reasons).length ? { reasons } : {}),
          });
      }}
      details={(p) => (
        <Show
          when={!p.original}
          fallback={
            <ReviewDetails
              open={p.open}
              onOpenChange={p.onOpenChange}
              media={p.media}
              onReport={p.onReport}
            />
          }
        >
          <Show when={entryOf(p.card)}>
            {(e) => (
              <Details
                open={p.open}
                onOpenChange={p.onOpenChange}
                card={e().card}
                media={p.media}
                project={projectOf(e().card.projectId)}
                onSaved={(card, c) => {
                  pushJudged({ card, liked: false });
                  send(card, { action: "keep", characterId: c.id });
                }}
                onReport={p.onReport}
              />
            )}
          </Show>
        </Show>
      )}
    />
  );
}
