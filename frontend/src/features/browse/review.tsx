import type { JSX } from "@solidjs/web";
import { Check, Undo2 } from "lucide";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { useDismiss } from "../../lib/back";
import { SHORTCUTS } from "../../lib/shortcut-keys";
import { desktop } from "../../lib/viewport";
import { ActionBar, ActionButton, BarDivider } from "../../ui/action-bar";
import { ContextMenu } from "../../ui/context-menu";
import { CardFace, FullScreen, type DeckMedia } from "../../ui/deck-card";
import { pinch, pullDetails } from "../../ui/deck-gestures";
import { DeckKeys } from "../../ui/deck-keys";
import type { Fling } from "../../ui/deck-release";
import { DEPTH, Light, Stack, type Role, type StackControl } from "../../ui/deck-stack";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { NoticeSlot } from "../../ui/notice-slot";
import { Sheet } from "../../ui/sheet";
import { BarAction } from "./bar-action";
import { dislikeRows, firstPart, moreRows, type Offer } from "./offer";
import { MoreMenu } from "./offer-bar";
import { ReviewEnd } from "./review-end";
import { type ReviewPages, useReviewPages } from "./review-pages";
import { warmImages } from "./warm";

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

/**
 * Shared swipe-deck Review for Civitai and Reddit listings. Deals unjudged items from the active
 * listing, feeding Like (save) and Dislike (hide) into Taste learning while keeping Skip
 * session-only and Undo instant.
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
  const [history, setHistory] = createSignal<{ item: T; action: Action }[]>([]);
  const [revived, setRevived] = createSignal<T[]>([]);
  const [bare, setBare] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const [rested, setRested] = createSignal(false);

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
    const back = revived().filter((item) => !judged.has(item.id));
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

  useDismiss(
    () => bare() && !!card(),
    () => setBare(false),
  );
  const controls = () => !bare();

  let stack: StackControl | undefined, bar: HTMLDivElement | undefined;
  const judge = (action: Action) => {
    const c = card();
    if (!c) return;
    stack?.fly(FLINGS[action]);
    setRevived((r) => r.filter((x) => x.id !== c.id));
    setHistory((h) => [...h, { item: c, action }]);
    if (action === "like") props.onLike(c);
    else if (action === "dislike") props.onDislike(c);
  };
  const undo = () => {
    const last = history().at(-1);
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    setRevived((r) => [last.item, ...r.filter((x) => x.id !== last.item.id)]);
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

  let warmed = false;
  createEffect(
    () => {
      if (!props.active) {
        warmed = false;
        return [];
      }
      if (rested()) warmed = true;
      if (!warmed) return [];
      return cards().slice(DEPTH, DEPTH + 6);
    },
    (ahead) =>
      warmImages(
        ahead.map((c) => (c.kind === "image" ? c.url : undefined)),
        true,
      ),
  );

  const zoom = () => {
    const c = card();
    if (c?.kind === "image") props.onZoom?.(c);
  };

  const topOffer = createMemo(() => {
    const c = card();
    return c ? props.offer(c) : undefined;
  });

  const face = (c: () => T, role: () => Role, moving: () => boolean, isRested: () => boolean) => {
    const top = () => role() === "top";
    const playing = createMemo<boolean>(
      (was) => props.active && role() !== "leaving" && (moving() ? !!was : top()),
    );
    const loaded = createMemo<boolean>(
      (was) => !!was || (!moving() && (top() || (role() === "next" && isRested()))),
    );
    const shown = createMemo(() => deckMedia(c()));
    return (
      <CardFace
        media={shown()}
        title={c().title}
        caption={c().subtitle}
        priority={top() ? "high" : "low"}
        playing={playing()}
        loaded={loaded()}
        bare={top() ? bare() : role() !== "leaving"}
        alone={bare() && (top() || role() === "leaving")}
        controls={controls()}
        onImageTap={() => setBare((b) => !b)}
        onWhy={() => setDetails(true)}
      >
        <Show when={top()}>
          <FullScreen alone={bare()} controls={controls()} onToggle={() => setBare((b) => !b)} />
        </Show>
      </CardFace>
    );
  };

  return (
    <div class="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
      <div
        ref={(el) => pinch(el, zoom)}
        class={[
          "flex min-h-0 flex-1 flex-col",
          bare() && card()
            ? "fixed inset-0 z-(--layer-raised) bg-media pt-[env(safe-area-inset-top)] pb-(--safe-bottom)"
            : "relative mx-(--media-inset)",
        ]}
        style={{ "container-type": "size" }}
      >
        <Show when={!card()}>
          <ReviewEnd pages={props.pages} />
        </Show>
        <Stack
          cards={cards()}
          control={(c) => (stack = c)}
          onRested={setRested}
          stamps={{ right: "Skipped.", left: "Not This.", down: "Liked." }}
          bar={() => bar}
          onFling={(to, id) => (id === card()?.id ? judge(VERDICTS[to]) : stack?.settle())}
          onDetails={() => setDetails(true)}
          face={face}
        />
        <Show when={bare() && card()}>
          <NoticeSlot class="pointer-events-auto absolute inset-x-3 top-(--safe-top) z-(--layer-raised) nest-bar bg-chrome [--nest-radius:9999px] px-3 text-on-media" />
        </Show>
        <Sheet
          open={details() && !!card()}
          onOpenChange={setDetails}
          title="Details"
          placement="right"
          reopens
        >
          <Show when={card()}>{(c) => props.details(c(), () => setDetails(false))}</Show>
        </Sheet>
      </div>
      <div
        ref={(el) => {
          bar = el;
          pullDetails(el, { start: () => !!card(), open: () => setDetails(true) });
        }}
        data-page-swipe
        class={[
          "@container relative flex shrink-0 touch-pan-x justify-center pt-2 transition-[translate] duration-(--duration-base) ease-(--ease-out) dock-area",
          { hidden: bare() || !card() },
        ]}
      >
        <Show when={card()}>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute top-0.5 h-1 w-8 rounded-full bg-border"
          />
        </Show>
        <Show when={topOffer()}>
          {(offer) => (
            <div class="max-md:w-full max-md:[&>*]:w-full max-md:[&>*]:flex-nowrap max-md:[&>*>div]:flex max-md:[&>*>div]:min-w-0">
              <ActionBar page dock>
                <div class="flex min-w-0 items-center text-muted max-md:flex-1 max-md:justify-between max-md:[&_button]:size-auto! max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-0! max-md:[&_button]:flex-1 max-md:[&>*]:flex max-md:[&>*]:flex-1">
                  <For each={firstPart(offer())} keyed={(a) => a.label}>
                    {(a) => <BarAction action={a()} compact={!desktop()} />}
                  </For>
                </div>
                <Show when={firstPart(offer()).length}>
                  <BarDivider />
                </Show>
                <div class="flex shrink-0 items-center gap-0.5">
                  <ActionButton
                    label="Undo"
                    keys={SHORTCUTS.Deck.undo.keys}
                    disabled={!history().length}
                    onClick={undo}
                  >
                    <Icon of={Undo2} />
                  </ActionButton>
                  <ActionButton
                    label="Like"
                    keys={SHORTCUTS.Deck.like.keys}
                    disabled={!card()}
                    mark
                    class="relative"
                    onClick={() => judge("like")}
                  >
                    <Light to="down" class="inset-0 bg-star/25" />
                    <Icon of={LIKE} class="relative" />
                  </ActionButton>
                  <ContextMenu class="contents" items={() => dislikeRows(offer())}>
                    <ActionButton
                      label="Dislike"
                      keys={SHORTCUTS.Deck.dislike.keys}
                      disabled={!card()}
                      mark
                      class="relative"
                      onClick={() => judge("dislike")}
                    >
                      <Light to="left" class="inset-0 bg-danger/25" />
                      <Icon of={DISLIKE} class="relative" />
                    </ActionButton>
                  </ContextMenu>
                  <ActionButton
                    label="Skip"
                    keys={SHORTCUTS.Deck.skip.keys}
                    disabled={!card()}
                    class="relative"
                    onClick={() => judge("skip")}
                  >
                    <Light to="right" class="inset-0 bg-warning/25" />
                    <Icon of={Check} class="relative" />
                  </ActionButton>
                  <MoreMenu items={() => moreRows(offer())} />
                </div>
              </ActionBar>
            </div>
          )}
        </Show>
      </div>
      <Show when={props.active}>
        <DeckKeys
          review
          accept={() => judge("skip")}
          like={() => judge("like")}
          dislike={() => judge("dislike")}
          undo={undo}
          back={() => setBare(false)}
          chrome={() => setBare((b) => !b)}
          details={() => setDetails(true)}
          canZoom={() => card()?.kind === "image" && !!props.onZoom}
          zoom={zoom}
        />
      </Show>
    </div>
  );
}
