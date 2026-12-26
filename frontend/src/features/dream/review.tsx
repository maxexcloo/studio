import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { reportError } from "../../queries/client";
import { isDecided, sendReview, type ReviewAction } from "../../queries/dream";
import { useLoraTitles } from "../../queries/library";
import { isAdmin, useMe } from "../../queries/settings";
import { setReviewDrop, setReviewTop, setReviewUndo } from "../gallery/deck-undo";
import { page, type Page } from "../shell/pages";
import { plainModelName } from "../viewer/facts";
import { mediaCaption, titleOf } from "./caption";
import { Deck, type DeckCard } from "./deck";
import { ReviewDetails } from "./details";
import { useDeckMenus } from "./menus";

const ACTIONS = { accept: "skip", dislike: "dislike", like: "like" } as const;

/**
 * Gallery Review: the gallery's unrated, unreviewed results dealt through the Dream deck. Like and
 * Dislike rate an item as the gallery does; Skip leaves it unrated, marked reviewed.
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
  const menus = useDeckMenus();
  const deckCard = (m: StoreMedia): DeckCard => ({
    id: m.id,
    kind: m.kind,
    title: m.title || titleOf(m.prompt),
    caption: mediaCaption(m, isAdmin(me) ? m.modelName : plainModelName(m.modelName), loraTitle),
    media: m,
  });
  const [done, setDone] = createSignal<{ id: number; action: ReviewAction }[]>([]);
  const [dropped, setDropped] = createSignal<ReadonlySet<number>>(new Set());
  createEffect(
    () => props.scope,
    () => {
      setDone([]);
      setDropped(new Set<number>());
    },
  );
  const apply = ({ id, action, undo }: { id: number; action: ReviewAction; undo?: boolean }) =>
    setDone((d) => (undo ? d.filter((x) => x.id !== id) : [...d, { id, action }]));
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
    kept().filter((m) => !done().some((d) => d.id === m.id) && !dropped().has(m.id)),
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
    if (last) judge({ ...last, undo: true });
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
  const drop = (ids: ReadonlySet<number>) => {
    setDropped((was) => new Set([...was, ...ids]));
    setDone((d) => d.filter((x) => !ids.has(x.id)));
  };
  setReviewDrop((all) => ({ ...all, [at]: drop }));
  onCleanup(() => setReviewDrop((all) => ({ ...all, [at]: undefined })));
  return (
    <Deck
      review
      menus={menus}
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
      onJudge={(card, verdict) => {
        judge({ id: card.id, action: ACTIONS[verdict] });
      }}
      onUndo={undo}
    />
  );
}
