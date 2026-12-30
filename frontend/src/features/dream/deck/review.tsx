import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { page, type Page } from "../../../app/pages/pages";
import { isAdmin, useMe } from "../../../queries/account/settings";
import { reportError } from "../../../queries/client/client";
import { useLoraTitles } from "../../../queries/library/library";
import { setReviewDrop, setReviewTop, setReviewUndo } from "../../gallery/review/deck-undo";
import { mediaLoraNames, plainModelName } from "../../items/facts/facts";
import { ReviewDetails } from "../../viewer/details/review-details";
import { isDecided, sendReview, type ReviewAction } from "../queries/deck";
import { mediaCaption, titleOf } from "./caption";
import { Deck, type DeckCard } from "./deck";
import { useDeckMenus } from "./menus";

/** What Undo takes back: one verdict, or the rest marked viewed in one go. */
type Done =
  | { id: number; action: ReviewAction }
  | { ids: ReadonlySet<number>; undo: () => Promise<unknown> };

const ACTIONS = { accept: "skip", dislike: "dislike", like: "like" } as const;

/**
 * Gallery Review: the gallery's unrated, unreviewed results dealt through the Dream deck. Like and
 * Dislike rate an item as the gallery does; Skip leaves it unrated, marked reviewed, unless a double
 * tap marked it liked, which Skip then saves.
 */
export function Review(props: {
  items: StoreMedia[];
  /** The list's search and filters: a change deals a new deck. */
  scope: string;
  empty: JSX.Element;
  /** The gallery page this review sits on, which the deck's keys wait for. */
  page: Page;
  onLow?: () => void;
}) {
  const me = useMe();
  const loraTitle = useLoraTitles();
  let like: (items: StoreMedia[]) => void = () => {};
  const menus = useDeckMenus({ onLike: (items) => like(items) });
  const deckCard = (m: StoreMedia): DeckCard => ({
    id: m.id,
    kind: m.kind,
    title: m.title || titleOf(m),
    caption: mediaCaption(m, isAdmin(me) ? m.modelName : plainModelName(m.modelName)),
    loras: mediaLoraNames(m, loraTitle).join(" · "),
    media: m,
  });
  const [done, setDone] = createSignal<Done[]>([]);
  const [dropped, setDropped] = createSignal<ReadonlySet<number>>(new Set());
  // Whether each judged card had been double-tapped, for the mark it shows if it comes back.
  const tapped = new Map<number, boolean>();
  createEffect(
    () => props.scope,
    () => {
      setDone([]);
      setDropped(new Set<number>());
      tapped.clear();
    },
  );
  const apply = ({ id, action, undo }: { id: number; action: ReviewAction; undo?: boolean }) =>
    setDone((d) => (undo ? d.filter((x) => "ids" in x || x.id !== id) : [...d, { id, action }]));
  const judge = (j: { id: number; action: ReviewAction; undo?: boolean }) => {
    apply(j);
    sendReview(j).catch((error: unknown) => {
      if (isDecided(error)) return;
      apply({ ...j, undo: !j.undo });
      reportError(error);
    });
  };
  // Showing a card marks it viewed, which drops it from an Unviewed review's list before its verdict, so
  // dealt cards stay until the scope changes.
  let dealt = { scope: "", items: [] as StoreMedia[] };
  const kept = createMemo(() => {
    const { items, scope } = props;
    if (dealt.scope !== scope) return (dealt = { scope, items }).items;
    const now = new Map(items.map((m) => [m.id, m]));
    const known = new Set(dealt.items.map((m) => m.id));
    dealt = {
      scope,
      items: [
        ...dealt.items.map((m) => now.get(m.id) ?? m),
        ...items.filter((m) => !known.has(m.id)),
      ],
    };
    return dealt.items;
  });
  const left = createMemo(() =>
    kept().filter(
      (m) =>
        !done().some((d) => ("ids" in d ? d.ids.has(m.id) : d.id === m.id)) && !dropped().has(m.id),
    ),
  );
  const cards = createMemo(() => left().map(deckCard));
  createEffect(
    () => left().length,
    (n) => {
      if (n < 15) props.onLow?.();
    },
  );
  const undo = () => {
    const last = done().at(-1);
    if (!last) return;
    if (!("ids" in last)) return judge({ ...last, undo: true });
    setDone((d) => d.filter((x) => x !== last));
    last.undo().catch((error: unknown) => {
      setDone((d) => [...d, last]);
      reportError(error);
    });
  };
  const at = untrack(() => props.page);
  const offerUndo = (run?: () => void) => setReviewUndo((all) => ({ ...all, [at]: run }));
  createEffect(
    () => done().length > 0,
    (can) => {
      offerUndo(can ? undo : undefined);
      return () => offerUndo();
    },
  );
  createEffect(
    () => {
      const first = left()[0];
      return first ? { id: first.id, createdAt: first.createdAt } : undefined;
    },
    (top) => {
      setReviewTop((all) => ({ ...all, [at]: top }));
      return () => setReviewTop((all) => ({ ...all, [at]: undefined }));
    },
  );
  const drop = (ids: ReadonlySet<number>, undo?: () => Promise<unknown>) => {
    if (undo) return void setDone((d) => [...d, { ids, undo }]);
    setDropped((was) => new Set([...was, ...ids]));
    setDone((d) => d.filter((x) => "ids" in x || !ids.has(x.id)));
  };
  setReviewDrop((all) => ({ ...all, [at]: drop }));
  onCleanup(() => setReviewDrop((all) => ({ ...all, [at]: undefined })));
  return (
    <Deck
      review
      menus={menus}
      control={(c) => void ({ like } = c)}
      details={(p) => (
        <ReviewDetails
          open={p.open}
          onOpenChange={p.onOpenChange}
          media={p.media}
          onReport={p.onReport}
        />
      )}
      cards={cards()}
      empty={props.empty}
      active={page() === props.page}
      canUndo={done().length > 0}
      revive={(id) => ({ liked: !!tapped.get(id) })}
      onJudge={(card, verdict, { liked }) => {
        tapped.set(card.id, liked);
        judge({ id: card.id, action: verdict === "accept" && liked ? "like" : ACTIONS[verdict] });
      }}
      onUndo={undo}
    />
  );
}
