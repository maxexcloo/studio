import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";

import { burst } from "../../lib/gestures/taps";
import { useDismiss } from "../../lib/history/back";
import { NoticeSlot } from "../notices/notice-slot";
import { pinch, pullDetails } from "./deck-gestures";
import { DeckKeys, type Keys } from "./deck-keys";
import { DEPTH, Stack, type Role, type StackControl } from "./deck-stack";
import type { Fling } from "./deck-swipe";

type Dealt = { id: string | number };

/** How long (ms) a tap waits for a second one, which likes, before it turns Full Screen on or off. */
const DOUBLE_TAP = 250;
/** How many cards past the mounted stack are warmed. */
const AHEAD = 8;

/**
 * What a deck of cards knows of its top one, for its caller and its `DeckFrame` alike: whether it
 * fills the screen, its Details are open and it was double-tapped to like it.
 */
export function createDeck<C extends Dealt>(o: {
  cards: () => C[];
  /** Whether the deck's page is showing. */
  active: () => boolean;
  /** Likes or unlikes what shows in the card's place, answering which, or nothing where it can't. */
  onDoubleTap?: () => boolean | undefined;
  /**
   * How the top card shows what it holds full screen, where it has a way of its own, as a
   * comparison's sides do in the viewer; else the card itself fills the screen.
   */
  fullScreen?: { has: () => boolean; open: () => void };
  /** Loads the pictures of the cards past the mounted ones, once the top card has settled. */
  warm: (ahead: C[]) => void;
  /** Called as another card takes the top, or this one is judged. */
  onReset?: () => void;
  /** Whether a card Undo puts back had been double-tapped. */
  revive?: (id: C["id"]) => boolean | undefined;
}) {
  const card = (): C | undefined => o.cards()[0];
  const [liked, setLiked] = createSignal(false);
  const [bare, setBare] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const [rested, setRested] = createSignal(false);
  // Full Screen lasts from card to card until it is left, or a card with one of its own comes up,
  // which a swipe meant to page through would otherwise judge.
  createEffect(
    () => bare() && !!o.fullScreen?.has(),
    (over) => void (over && setBare(false)),
  );
  useDismiss(
    () => bare() && !!card(),
    () => setBare(false),
  );
  let tap: number | undefined;
  const dropTap = () => {
    clearTimeout(tap);
    tap = undefined;
  };
  onCleanup(dropTap);
  const reset = () => {
    dropTap();
    setLiked(false);
    o.onReset?.();
  };
  createEffect(
    () => card()?.id,
    (id) => {
      reset();
      const back = id === undefined ? undefined : o.revive?.(id);
      if (back !== undefined) setLiked(back);
    },
  );
  // Once the top card has settled, warm cards past the mounted stack so swiping stays instant.
  let warmed = false;
  createEffect(
    (): C[] => {
      if (!o.active()) {
        warmed = false;
        return [];
      }
      if (rested()) warmed = true;
      return warmed ? o.cards().slice(DEPTH, DEPTH + AHEAD) : [];
    },
    (ahead) => void o.warm(ahead),
  );
  const toggleLiked = () => {
    const on = !liked();
    setLiked(on);
    return on;
  };
  const toggleBare = () => {
    if (!bare() && o.fullScreen?.has()) o.fullScreen.open();
    else setBare((b) => !b);
  };
  let stack: StackControl | undefined;
  return {
    active: o.active,
    bare,
    card,
    cards: o.cards,
    details,
    liked,
    setBare,
    setDetails,
    setLiked,
    setRested,
    /** What lies over the media shows, except in Full Screen. */
    controls: () => !bare(),
    toggleBare,
    toggleLiked,
    tapImage: (e: MouseEvent) => {
      if (tap === undefined) {
        tap = window.setTimeout(() => {
          tap = undefined;
          toggleBare();
        }, DOUBLE_TAP);
        return;
      }
      dropTap();
      const on = (o.onDoubleTap ?? toggleLiked)();
      if (on !== undefined) burst(e.clientX, e.clientY, on);
    },
    /** Whether a tap waits to open the top card's own Full Screen, which a swipe after it is meant for. */
    opening: () => tap !== undefined && !!o.fullScreen?.has(),
    /** Sends the top card off its way, answering whether it was double-tapped to like it. */
    fly: (to: Fling) => {
      const was = liked();
      stack?.fly(to);
      reset();
      return was;
    },
    /** Springs a dragged card back. */
    settle: () => stack?.settle(),
    control: (c: StackControl) => void (stack = c),
  };
}
type DeckState<C extends Dealt> = ReturnType<typeof createDeck<C>>;

/** One card's face as the deck has it: what `CardFace` takes of it, and whether it is the top one. */
export type FaceState = {
  top: () => boolean;
  loaded: () => boolean;
  shared: {
    readonly playing: boolean;
    readonly loaded: boolean;
    readonly priority: "high" | "low";
    readonly bare: boolean;
    readonly alone: boolean;
    readonly controls: boolean;
    onImageTap: (e: MouseEvent) => void;
    onWhy: () => void;
  };
};

/**
 * The deck Dream, gallery Review and Browse's Review all deal: its cards, their gestures, keys and
 * Full Screen, Details and the bar beneath. The caller draws each card's face and turns each
 * verdict into its own change.
 */
export function DeckFrame<C extends Dealt>(props: {
  deck: DeckState<C>;
  empty: JSX.Element;
  /** A card's face, made once while it shows. */
  face: (card: () => C, state: FaceState) => JSX.Element;
  onFling: (to: Fling) => void;
  /** Review: Skip in place of Accept. */
  review?: boolean;
  /** A storyboard's stills: Approve in place of Accept, and Redo in place of Dislike. */
  approval?: boolean;
  /** Something else covers the top card, whose clip waits and which no swipe judges. */
  covered?: boolean;
  /** The cards have Details, which `sheet` holds. */
  hasDetails: boolean;
  sheet: JSX.Element;
  bar: JSX.Element;
  zoom: () => void;
  keys: Omit<Keys, "approval" | "back" | "chrome" | "details" | "review" | "zoom">;
}) {
  // One deck for the frame's life, made beside it.
  // oxlint-disable-next-line solid/reactivity
  const deck = props.deck;
  const { bare, card, controls } = deck;
  let bar: HTMLDivElement | undefined;
  const locked = () => !!props.covered || deck.opening();
  const openDetails = () => {
    if (props.hasDetails) deck.setDetails(true);
  };
  /** A card's face: the top one live, the rest as they arrived. */
  const face = (
    c: () => C,
    role: () => Role,
    moving: () => boolean,
    rested: () => boolean,
  ): JSX.Element => {
    const top = () => role() === "top";
    // Loading, starting or stopping a clip stalls WebKit's frames, so clips stay as they are while a card moves,
    // except leaving and covered cards stop immediately so hidden videos never play audio.
    const playing = createMemo<boolean>(
      (was) =>
        deck.active() &&
        role() !== "leaving" &&
        !(top() && props.covered) &&
        (moving() ? !!was : top()),
    );
    const loaded = createMemo<boolean>(
      (was) =>
        deck.active() && (!!was || (!moving() && (top() || (role() === "next" && rested())))),
    );
    return props.face(c, {
      top,
      loaded,
      shared: {
        get playing() {
          return playing();
        },
        get loaded() {
          return loaded();
        },
        get priority() {
          return top() ? "high" : "low";
        },
        get bare() {
          return top() ? bare() : role() !== "leaving";
        },
        get alone() {
          return bare() && (top() || role() === "leaving");
        },
        get controls() {
          return controls();
        },
        onImageTap: deck.tapImage,
        onWhy: () => deck.setDetails(true),
      },
    });
  };
  return (
    // The card sits on the media gutter, wherever it is dealt.
    <div class="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
      {/* Full Screen takes the whole screen, over Studio's own bars. */}
      <div
        ref={(el) => pinch(el, () => props.zoom())}
        class={[
          "flex min-h-0 flex-1 flex-col",
          bare() && card()
            ? "fixed inset-0 z-(--layer-raised) bg-media pt-[env(safe-area-inset-top)] pb-(--safe-bottom)"
            : "relative mx-(--media-inset)",
        ]}
        style={{ "container-type": "size" }}
      >
        <Show when={!card()}>{props.empty}</Show>
        <Stack
          cards={deck.cards()}
          control={deck.control}
          onRested={deck.setRested}
          locked={locked()}
          stamps={{
            right: props.review ? "Skipped." : props.approval ? "Approved." : "Kept.",
            left: props.approval ? "Redo." : "Not This.",
            down: "Liked.",
          }}
          bar={() => bar}
          // A card that left the top mid-drag, as an Undo or refetch can make it, springs back unjudged.
          onFling={(to, id) => (id === card()?.id ? props.onFling(to) : deck.settle())}
          onDetails={openDetails}
          face={face}
        />
        <Show when={bare() && card()}>
          {/* Full Screen covers the top bar, so a notification shows over the card's top edge. */}
          <NoticeSlot class="pointer-events-auto absolute inset-x-3 top-(--safe-top) z-(--layer-raised) nest-bar bg-chrome [--nest-radius:9999px] px-3 text-on-media" />
        </Show>
        {props.sheet}
      </div>
      <div
        ref={(el) => {
          bar = el;
          pullDetails(el, { start: () => !!card() && props.hasDetails, open: openDetails });
        }}
        data-page-swipe
        class={[
          "page-bar @container relative flex shrink-0 touch-pan-x justify-center pt-2 transition-[translate] duration-(--duration-base) ease-(--ease-out) dock-area",
          { hidden: bare() || !card() },
        ]}
      >
        {/* Swiping up on the bar pulls Details up. */}
        <Show when={card() && props.hasDetails}>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute top-0.5 h-1 w-8 rounded-full bg-border"
          />
        </Show>
        {props.bar}
      </div>
      <Show when={deck.active()}>
        <DeckKeys
          {...props.keys}
          review={props.review}
          approval={props.approval}
          back={() => deck.setBare(false)}
          chrome={deck.toggleBare}
          details={props.hasDetails ? openDetails : undefined}
          zoom={() => props.zoom()}
        />
      </Show>
    </div>
  );
}
