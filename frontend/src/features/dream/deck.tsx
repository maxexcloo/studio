import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { burst, doubleTapper } from "../../lib/taps";
import { Page } from "../../ui/page";
import { openReport } from "../viewer/report";
import { CardFace, type CardSide } from "./card";
import { DeckBar } from "./deck-bar";
import { DeckKeys } from "./deck-keys";
import { Stack, type Role, type StackControl } from "./deck-stack";
import type { DeckMenus } from "./menus";
import type { Fling } from "./swipe";
import type { Reason, Verdict } from "./verdict";

const VERDICTS: Record<Fling, Verdict> = { right: "accept", left: "dislike", up: "like" };
const FLINGS: Record<Verdict, Fling> = { accept: "right", dislike: "left", like: "up" };

/** A card in the deck: Dream's cards and comparisons and Review's gallery items all reduce to this. */
export type DeckCard = {
  id: number;
  kind: string;
  prompt: string;
  caption: string;
  /** The card's one result, or none once it was deleted. */
  media?: StoreMedia;
  /** The item this one was made from, for the Original toggle. */
  parent?: StoreMedia;
  /** A comparison's results, judged together: picking one is the verdict, or an answer for all. */
  sides?: CardSide[];
};

export type DeckDetails = (p: {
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

/**
 * The deck shared by Dream and gallery Review: judge the top card with Dislike, Like or Accept. The
 * caller turns each verdict into its own change.
 */
export function Deck(props: {
  cards: DeckCard[];
  empty: JSX.Element;
  /** Whether the deck's page is showing, which its keys wait for. */
  active: boolean;
  canUndo: boolean;
  onUndo: () => void;
  /** The view a card was judged in, when Undo puts it back. */
  revive?: (id: number) => Pick<Judged, "liked"> | undefined;
  onJudge: (card: DeckCard, verdict: Verdict, judged: Judged) => void;
  /** A comparison's winner was picked. */
  onPick?: (card: DeckCard, winner: StoreMedia) => void;
  /** Review: Skip in place of Accept, and no reasons for Dislike. */
  review?: boolean;
  details?: DeckDetails;
  menus?: (card: DeckCard, media: StoreMedia) => DeckMenus | undefined;
  /** Called with each result as it shows. */
  onShown?: (media: StoreMedia) => void;
  /** Verdicts wait, as while a new version of the card is being made. */
  hold?: boolean;
  children?: JSX.Element;
}) {
  const card = () => props.cards[0];
  const [liked, setLiked] = createSignal(false);
  const [bare, setBare] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const [side, setSide] = createSignal(0);
  const media = () => card()?.sides?.[side()]?.media ?? card()?.media;
  const [original, setOriginal] = createSignal(false);
  const parent = () => card()?.parent;

  const isDoubleImage = doubleTapper();
  const tapImage = (e: MouseEvent) => {
    setBare((b) => !b);
    if (!isDoubleImage()) return;
    const on = !liked();
    setLiked(on);
    burst(e.clientX, e.clientY, on);
  };

  let stack: StackControl | undefined, bar: HTMLDivElement | undefined;
  const reset = () => {
    setLiked(false);
    setBare(false);
    setOriginal(false);
    setSide(0);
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
  const pick = (n: number) => {
    const c = card(),
      winner = c?.sides?.[n]?.media;
    if (!c || !winner) return;
    if (props.hold) return stack?.settle();
    stack?.fly("up", false);
    reset();
    props.onPick?.(c, winner);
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
  const report = () => {
    const m = media();
    if (m) openReport(m);
  };

  /** A card's face: the top one live, the rest as they arrived. */
  const face = (c: () => DeckCard, role: () => Role) => {
    const top = () => role() === "top";
    return (
      <CardFace
        front={top()}
        prompt={c().prompt}
        caption={c().caption}
        media={top() && original() && parent() ? parent() : c().media}
        bare={top() ? bare() : role() === "behind"}
        onImageTap={tapImage}
        onWhy={() => setDetails(true)}
        sides={c().sides}
        selected={side()}
        onSelect={setSide}
        onPick={pick}
      >
        <Show when={top() && parent()}>
          <button
            type="button"
            aria-pressed={original() ? "true" : "false"}
            onClick={() => setOriginal((o) => !o)}
            class={[
              "absolute top-3 left-3 min-h-11 rounded-full bg-scrim px-4 text-sm text-white transition-opacity duration-(--duration-base)",
              { "pointer-events-none opacity-0": bare() },
            ]}
          >
            {original() ? "Original" : "Current"}
          </button>
        </Show>
      </CardFace>
    );
  };

  return (
    // The gallery's own page already gives Review the inset and width.
    <Page
      class={`flex min-h-0 flex-1 flex-col pb-(--safe-bottom) ${props.review ? "max-w-none! px-0!" : "max-w-5xl"}`}
    >
      <div class="relative flex min-h-0 flex-1 flex-col" style={{ "container-type": "size" }}>
        <Show when={!card()}>{props.empty}</Show>
        <Stack
          cards={props.cards}
          control={(c) => (stack = c)}
          stamps={{ right: props.review ? "Skipped." : "Kept.", left: "Not This.", up: "Liked." }}
          bar={() => bar}
          onFling={(to) => judge(VERDICTS[to])}
          onDetails={() => props.details && setDetails(true)}
          face={face}
        />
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
        ref={bar}
        class={[
          "@container flex shrink-0 justify-center pt-2",
          { hidden: !card() && !props.canUndo },
        ]}
      >
        <DeckBar
          review={props.review}
          canUndo={props.canUndo}
          undo={props.onUndo}
          disabled={!card() || !!props.hold}
          menus={card() && media() ? props.menus?.(card()!, media()!) : undefined}
          liked={liked()}
          dislike={(r) => judge("dislike", r)}
          like={() => judge("like")}
          accept={() => judge("accept")}
          report={report}
          details={props.details && (() => setDetails(true))}
        />
      </div>
      {props.children}
      <Show when={props.active}>
        <DeckKeys
          accept={() => judge("accept")}
          like={() => judge("like")}
          dislike={() => judge("dislike")}
          pick={props.onPick && pick}
          undo={props.onUndo}
          upscale={() =>
            document.querySelector<HTMLElement>('[role="toolbar"] [data-menu="upscale"]')?.click()
          }
          review={props.review}
          back={() => setBare(false)}
          chrome={() => setBare((b) => !b)}
          details={() => props.details && setDetails(true)}
        />
      </Show>
    </Page>
  );
}
