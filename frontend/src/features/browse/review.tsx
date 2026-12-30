import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
} from "solid-js";

import { warmImages } from "../../app/pages/warm-images";
import { desktop } from "../../lib/screen/viewport";
import { Button } from "../../ui/buttons/button";
import { DeckActions } from "../../ui/deck/deck-actions";
import { CardFace, FullScreen, type DeckMedia } from "../../ui/deck/deck-card";
import { createDeck, DeckFrame, type FaceState } from "../../ui/deck/deck-frame";
import type { Fling } from "../../ui/deck/deck-swipe";
import { Sheet } from "../../ui/layers/sheet";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { BarAction } from "./bar-action";
import { dislikeRows, firstPart, moreRows, type Offer } from "./offer";
import { MoreMenu } from "./offer-bar";
import { reviewEnd, type ReviewPages, useReviewPages } from "./review-pages";

type Action = "like" | "dislike" | "skip";
const VERDICTS: Record<Fling, Action> = { right: "skip", left: "dislike", down: "like" };
const FLINGS: Record<Action, Fling> = { skip: "right", dislike: "left", like: "down" };

/** One browsed image or video dealt through the shared swipe deck. */
export type BrowseCard = {
  id: string;
  kind: "image" | "video";
  title: string;
  subtitle: string;
  url: string;
  stream?: string;
  thumbnail: string;
  width?: number;
  height?: number;
  liked: boolean;
  hidden: boolean;
};

/** A browsed item's addresses as the shared card takes them: a video plays its stream where the browser can. */
const deckMedia = (c: BrowseCard): DeckMedia => {
  const native =
    !!c.stream && !!document.createElement("video").canPlayType("application/vnd.apple.mpegurl");
  const still = c.kind === "image" ? c.url : c.thumbnail;
  return {
    kind: c.kind,
    title: c.title,
    width: c.width,
    height: c.height,
    still,
    thumbnail: c.thumbnail === still ? undefined : c.thumbnail,
    clip: native ? c.stream! : c.url,
  };
};

/** What stands in the cards' place: the wait, Try Again, Search More where the grid would offer it, or the end. */
function ReviewEnd(props: { pages: ReviewPages }) {
  const end = () => reviewEnd(props.pages);
  const next = (label: string) => (
    <Button variant="secondary" onClick={() => void props.pages.more.fetchNextPage()}>
      {label}
    </Button>
  );
  return (
    <Switch fallback={<LoadingState label="Loading Review" />}>
      <Match when={end() === "failed"}>
        <Empty action={next("Try Again")}>Couldn't load more.</Empty>
      </Match>
      <Match when={end() === "paused"}>
        {/* A search read as far as it goes has no more to offer. */}
        <Empty action={props.pages.more.hasNextPage && next("Search More")}>
          No Matches So Far
        </Empty>
      </Match>
      <Match when={end() === "done"}>
        <Empty>All Caught Up</Empty>
      </Match>
    </Switch>
  );
}

/**
 * Shared swipe-deck Review for Civitai and Reddit listings. Deals unjudged items from the active
 * listing, feeding Like (save) and Dislike (hide) into Taste learning while keeping Skip
 * session-only and Undo instant. As in Dream, a double tap marks the card liked, so skipping it likes it.
 */
export function BrowseReview<T extends BrowseCard>(props: {
  items: T[];
  /** Listing scope: changing it clears session skips and Undo history. */
  scope: string;
  pages: ReviewPages;
  active: boolean;
  onTop?: (item: T | undefined) => void;
  onLike: (item: T) => void;
  onUnlike: (item: T) => void;
  onDislike: (item: T) => void;
  onUndislike: (item: T) => void;
  onUndoReady?: (run?: () => void) => void;
  onZoom?: (item: T) => void;
  offer: (item: T) => Offer;
  details: (item: T, close: () => void) => JSX.Element;
}) {
  /** Each verdict and what it did, a skipped card double-tapped to like it (`tapped`) being liked. */
  type Judged = { item: T; action: Action; tapped: boolean };
  const [history, setHistory] = createSignal<Judged[]>([]);
  const [revived, setRevived] = createSignal<Judged[]>([]);

  createEffect(
    () => props.scope,
    () => {
      setHistory([]);
      setRevived([]);
    },
  );

  const judgedIds = createMemo(() => new Set(history().map((h) => h.item.id)));
  const cards = createMemo(() => {
    const judged = judgedIds();
    const back = revived().flatMap(({ item }) => (judged.has(item.id) ? [] : [item]));
    const backIds = new Set(back.map((item) => item.id));
    const fresh = props.items.filter(
      (item) => !judged.has(item.id) && !backIds.has(item.id) && !item.liked && !item.hidden,
    );
    return [...back, ...fresh];
  });
  const card = () => cards()[0];

  useReviewPages(
    () => cards().length,
    () => props.pages,
  );
  createEffect(card, (top) => void props.onTop?.(top));
  onCleanup(() => props.onTop?.(undefined));

  const deck = createDeck<T>({
    cards,
    active: () => props.active,
    warm: (ahead) =>
      warmImages(
        ahead.map((c) => (c.kind === "image" ? c.url : undefined)),
        true,
      ),
    revive: (id) => revived().find((r) => r.item.id === id)?.tapped,
  });
  const judge = (verdict: Action) => {
    const c = card();
    if (!c) return;
    const tapped = deck.fly(FLINGS[verdict]);
    const action = verdict === "skip" && tapped ? "like" : verdict;
    setRevived((r) => r.filter((x) => x.item.id !== c.id));
    setHistory((h) => [...h, { item: c, action, tapped }]);
    if (action === "like") props.onLike(c);
    else if (action === "dislike") props.onDislike(c);
  };
  const undo = () => {
    const last = history().at(-1);
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    setRevived((r) => [last, ...r.filter((x) => x.item.id !== last.item.id)]);
    if (last.action === "like") props.onUnlike(last.item);
    else if (last.action === "dislike") props.onUndislike(last.item);
  };

  createEffect(
    () => history().length > 0,
    (can) => {
      props.onUndoReady?.(can ? undo : undefined);
      return () => props.onUndoReady?.(undefined);
    },
  );

  const zoom = () => {
    const c = card();
    if (c?.kind === "image") props.onZoom?.(c);
  };

  const topOffer = createMemo(() => {
    const c = card();
    return c ? props.offer(c) : undefined;
  });

  const face = (c: () => T, { top, shared }: FaceState) => {
    const shown = createMemo(() => deckMedia(c()));
    return (
      <CardFace {...shared} media={shown()} title={c().title} caption={c().subtitle}>
        <Show when={top()}>
          <FullScreen alone={deck.bare()} controls={deck.controls()} onToggle={deck.toggleBare} />
        </Show>
      </CardFace>
    );
  };

  return (
    <DeckFrame
      deck={deck}
      empty={<ReviewEnd pages={props.pages} />}
      face={face}
      onFling={(to) => judge(VERDICTS[to])}
      review
      hasDetails
      sheet={
        <Sheet
          open={deck.details() && !!card()}
          onOpenChange={deck.setDetails}
          title="Details"
          placement="right"
          reopens
        >
          <Show when={card()}>{(c) => props.details(c(), () => deck.setDetails(false))}</Show>
        </Sheet>
      }
      bar={
        <Show when={topOffer()}>
          {(offer) => (
            <DeckActions
              review
              wide={!!firstPart(offer()).length}
              tools={
                <For each={firstPart(offer())} keyed={(a) => a.label}>
                  {(a) => <BarAction action={a()} compact={!desktop()} />}
                </For>
              }
              disabled={!card()}
              liked={deck.liked()}
              canUndo={!!history().length}
              onUndo={undo}
              like={() => judge("like")}
              dislike={() => judge("dislike")}
              dislikeItems={() => dislikeRows(offer())}
              accept={() => judge("skip")}
              more={<MoreMenu items={() => moreRows(offer())} />}
            />
          )}
        </Show>
      }
      zoom={zoom}
      keys={{
        accept: () => judge("skip"),
        like: () => judge("like"),
        dislike: () => judge("dislike"),
        undo,
        canZoom: () => card()?.kind === "image" && !!props.onZoom,
      }}
    />
  );
}
