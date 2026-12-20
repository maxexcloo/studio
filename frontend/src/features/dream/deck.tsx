import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useBack } from "../../lib/back";
import { drag, flung } from "../../lib/drag";
import { burst, doubleTapper } from "../../lib/taps";
import { NoticeSlot } from "../../ui/notice-slot";
import { openReport } from "../viewer/report";
import { CardFace, Still } from "./card";
import { Corners, type Sides } from "./corners";
import { DeckBar } from "./deck-bar";
import { DeckKeys } from "./deck-keys";
import { Stack, type Role, type StackControl } from "./deck-stack";
import type { DeckMenus } from "./menus";
import { MixBadge } from "./mix";
import type { Fling } from "./release";
import type { Reason, Verdict } from "./verdict";

const VERDICTS: Record<Fling, Verdict> = { right: "accept", left: "dislike", up: "like" };
const FLINGS: Record<Verdict, Fling> = { accept: "right", dislike: "left", like: "up" };

/** A card in the deck: Dream's cards, each result of its cards with several, and Review's gallery items all reduce to this. */
export type DeckCard = {
  id: number;
  kind: string;
  title: string;
  caption: string;
  /** The card's one result, or none once it was deleted. */
  media?: StoreMedia;
  /** The item this one was made from, for the Original toggle. */
  parent?: StoreMedia;
  /** Why Dream made it, for its mix badge; Review's items have none. */
  source?: string;
  /** A comparison's sides, for its switch. */
  sides?: Sides;
};

type DeckDetails = (p: {
  card: DeckCard;
  media?: StoreMedia;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReport: () => void;
}) => JSX.Element;

/** What the deck knew when a card was judged. */
export type Judged = {
  /** Double-tapped to like it. */
  liked: boolean;
  reason?: Reason;
};

const AloneVerdicts = lazy(() => import("./alone"));

/**
 * The deck shared by Dream and gallery Review: judge the top card with Dislike, Like or Accept. The
 * caller turns each verdict into its own change.
 */
export function Deck(props: {
  cards: DeckCard[];
  empty: JSX.Element;
  /** Whether the deck's page is showing, which its keys and clips wait for. */
  active: boolean;
  canUndo: boolean;
  onUndo: () => void;
  /** Undo sits in the page's header rather than the bar, as in Dream. */
  /** The view a card was judged in, when Undo puts it back. */
  revive?: (id: number) => Pick<Judged, "liked"> | undefined;
  onJudge: (card: DeckCard, verdict: Verdict, judged: Judged) => void;
  /** Review: Skip in place of Accept, and no reasons for Dislike. */
  review?: boolean;
  details?: DeckDetails;
  menus?: (media: StoreMedia) => DeckMenus | undefined;
  /** Called with each result as it shows. */
  onShown?: (media: StoreMedia) => void;
  /** Verdicts wait, as while a new version of the card is being made. */
  hold?: boolean;
}) {
  const card = () => props.cards[0];
  const [liked, setLiked] = createSignal(false);
  const [bare, setBare] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const media = () => card()?.media;
  const [original, setOriginal] = createSignal(false);
  const parent = () => card()?.parent;

  // Media Alone lasts from card to card until it is left.
  useBack(
    () => bare() && !!card(),
    () => setBare(false),
  );
  const isDoubleImage = doubleTapper();
  // What lies over the media: shown at first, and hidden at first in Full Screen; a tap on the media
  // shows or hides it, which lasts from card to card.
  const [controls, setControls] = createSignal(() => !bare());
  const tapImage = (e: MouseEvent) => {
    setControls(!controls());
    if (!isDoubleImage()) return;
    const on = !liked();
    setLiked(on);
    burst(e.clientX, e.clientY, on);
  };

  let stack: StackControl | undefined, bar: HTMLDivElement | undefined;
  const reset = () => {
    setLiked(false);
    setOriginal(false);
  };
  const judge = (action: Verdict, reason?: Reason) => {
    const c = card();
    if (!c) return;
    if (props.hold) return stack?.settle();
    const judged = { liked: liked(), reason };
    stack?.fly(FLINGS[action]);
    reset();
    props.onJudge(c, action, judged);
  };
  createEffect(
    () => card()?.id,
    (id) => {
      reset();
      const back = id === undefined ? undefined : props.revive?.(id);
      if (back) setLiked(back.liked);
    },
  );
  createEffect(
    () => (props.active ? media() : undefined),
    (m) => {
      if (m) props.onShown?.(m);
    },
  );
  const pullDetails = (el: HTMLDivElement) => {
    bar = el;
    drag(el, {
      start: () => !!card() && !!props.details,
      move: () => {},
      end: (d) => {
        if (d.axis === "y" && d.y < 0 && flung(d.y, d.vy, 40)) setDetails(true);
      },
      cancel: () => {},
    });
  };
  const report = () => {
    const m = media();
    if (m) openReport(m);
  };

  /** A card's face: the top one live, the rest as they arrived. */
  const face = (
    c: () => DeckCard,
    role: () => Role,
    moving: () => boolean,
    rested: () => boolean,
  ) => {
    const top = () => role() === "top";
    // Loading, starting or stopping a clip stalls WebKit's frames, so clips stay as they are while a card moves.
    const playing = createMemo<boolean>((was) => props.active && (moving() ? !!was : top()));
    const loaded = createMemo<boolean>(
      (was) => !!was || (!moving() && (top() || (role() === "next" && rested()))),
    );
    return (
      <CardFace
        playing={playing()}
        loaded={loaded()}
        title={c().title}
        caption={c().caption}
        media={c().media}
        bare={top() ? bare() : role() !== "leaving"}
        alone={bare() && (top() || role() === "leaving")}
        controls={controls()}
        onImageTap={tapImage}
        onWhy={() => setDetails(true)}
      >
        {/* The original stays decoded over the result, so Original shows it at once. */}
        <Show when={c().parent}>
          {(p) => (
            <div
              class={[
                "pointer-events-none absolute inset-0 bg-surface",
                { "opacity-0": !(top() && original()) },
              ]}
            >
              <Still media={p()} />
            </div>
          )}
        </Show>
        <Show when={controls() && c().source}>{(source) => <MixBadge source={source()} />}</Show>
        <Show when={top()}>
          <Corners
            sides={c().sides}
            original={
              parent() ? { on: original(), toggle: () => setOriginal((o) => !o) } : undefined
            }
            alone={bare()}
            controls={controls()}
            toggleAlone={() => setBare((b) => !b)}
          />
        </Show>
      </CardFace>
    );
  };

  return (
    // Dream's card sits on the media gutter; the gallery's own page already gives Review its inset and width.
    <div class={["mx-auto flex min-h-0 w-full flex-1 flex-col", { "max-w-5xl": !props.review }]}>
      {/* Media Alone takes the whole screen, over Studio's own bars. */}
      <div
        class={[
          "flex min-h-0 flex-1 flex-col",
          bare() && card()
            ? "fixed inset-0 z-(--layer-raised) bg-media pt-[env(safe-area-inset-top)] pb-(--safe-bottom)"
            : ["relative", { "px-(--media-inset)": !props.review }],
        ]}
        style={{ "container-type": "size" }}
      >
        <Show when={!card()}>{props.empty}</Show>
        <Stack
          cards={props.cards}
          control={(c) => (stack = c)}
          stamps={{ right: props.review ? "Skipped." : "Kept.", left: "Not This.", up: "Liked." }}
          bar={() => bar}
          // A card that left the top mid-drag, as an Undo or refetch can make it, springs back unjudged.
          onFling={(to, id) => (id === card()?.id ? judge(VERDICTS[to]) : stack?.settle())}
          onDetails={() => props.details && setDetails(true)}
          face={face}
        />
        <Show when={bare() && card()}>
          {/* Full Screen covers the top bar, so a notification shows over the card's top edge. */}
          <NoticeSlot class="pointer-events-auto absolute inset-x-3 top-(--safe-top) z-(--layer-raised) nest-bar rounded-full bg-chrome px-3 text-on-media" />
          <Loading fallback={null}>
            <AloneVerdicts
              shown={controls()}
              review={props.review}
              undo={{ can: props.canUndo, run: props.onUndo }}
              disabled={!!props.hold}
              liked={liked()}
              dislike={() => judge("dislike")}
              like={() => judge("like")}
              accept={() => judge("accept")}
            />
          </Loading>
        </Show>
        <Show when={card() && props.details}>
          {(render) =>
            render()({
              get card() {
                return card()!;
              },
              get media() {
                return media();
              },
              get open() {
                return details();
              },
              onOpenChange: setDetails,
              onReport: report,
            })
          }
        </Show>
      </div>
      <div
        ref={pullDetails}
        class={[
          "@container relative flex shrink-0 touch-pan-x justify-center pt-2 dock-area",
          { hidden: bare() || (!card() && !(props.review && props.canUndo)) },
        ]}
      >
        {/* Swiping up on the bar pulls Details up. */}
        <Show when={card() && props.details}>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute top-0.5 h-1 w-8 rounded-full bg-border"
          />
        </Show>
        <DeckBar
          review={props.review}
          undo={{ can: props.canUndo, run: props.onUndo }}
          disabled={!card() || !!props.hold}
          menus={media() ? props.menus?.(media()!) : undefined}
          liked={liked()}
          dislike={(r) => judge("dislike", r)}
          like={() => judge("like")}
          accept={() => judge("accept")}
          report={report}
        />
      </div>
      <Show when={props.active}>
        <DeckKeys
          accept={() => judge("accept")}
          like={() => judge("like")}
          dislike={() => judge("dislike")}
          undo={props.onUndo}
          upscale={() => {
            const m = media();
            if (m) props.menus?.(m)?.upscaleNow();
          }}
          review={props.review}
          back={() => setBare(false)}
          chrome={() => setBare((b) => !b)}
          details={() => props.details && setDetails(true)}
        />
      </Show>
    </div>
  );
}
