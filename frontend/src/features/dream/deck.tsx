import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useDismiss } from "../../lib/back";
import { drag, flung } from "../../lib/drag";
import { burst } from "../../lib/taps";
import { useRating } from "../../queries/media";
import { DeckKeys } from "../../ui/deck-keys";
import type { Fling } from "../../ui/deck-release";
import { DEPTH, Stack, type Role, type StackControl } from "../../ui/deck-stack";
import { NoticeSlot } from "../../ui/notice-slot";
import { useOpenViewer } from "../viewer/link";
import { openReport } from "../viewer/report";
import { CardFace, Still } from "./card";
import { Clip } from "./clip";
import { Corners, type Sides } from "./corners";
import { DeckBar } from "./deck-bar";
import { warmDeckImages } from "./image-ahead";
import type { DeckMenus } from "./menus";
import { MixBadge } from "./mix";
import type { Reason, Verdict } from "./verdict";

const VERDICTS: Record<Fling, Verdict> = { right: "accept", left: "dislike", down: "like" };
const FLINGS: Record<Verdict, Fling> = { accept: "right", dislike: "left", like: "down" };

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
  /** The original item's heading and metadata line while Original is toggled on. */
  parentTitle?: string;
  parentCaption?: string;
  /** Why Dream made it, for its mix badge; Review's items have none. */
  source?: string;
  /** A comparison's sides, for its switch. */
  sides?: Sides;
};

type DeckDetails = (p: {
  card: DeckCard;
  media?: StoreMedia;
  original?: boolean;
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

/** How long (ms) a tap waits for a second one, which likes, before it turns Full Screen on or off. */
const DOUBLE_TAP = 250;
/** How far (px) two fingers spread before the picture opens to zoom. */
const PINCH = 40;

/**
 * The deck shared by Dream and gallery Review: judge the top card with Dislike, Like or Accept. The
 * caller turns each verdict into its own change.
 */
export function Deck(props: {
  cards: DeckCard[];
  empty: JSX.Element;
  /** Whether the deck's page is showing, which its keys and clips wait for. */
  active: boolean;
  canUndo?: boolean;
  onUndo: () => void;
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
  /** Hands back Accept for the top card, as taking its result to the composer does. */
  control?: (c: { accept: () => void }) => void;
}) {
  const openViewer = useOpenViewer();
  const rating = useRating();
  const card = () => props.cards[0];
  const [liked, setLiked] = createSignal(false);
  const [bare, setBare] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const [rested, setRested] = createSignal(false);
  const media = () => card()?.media;
  const [original, setOriginal] = createSignal(false);
  const parent = () => card()?.parent;
  const [parentVerdicts, setParentVerdicts] = createSignal<Record<number, string>>({});
  const liveParent = () => {
    const p = parent();
    if (!p) return undefined;
    const v = parentVerdicts()[p.id];
    return v !== undefined ? { ...p, verdict: v } : p;
  };
  const showingOriginal = () => original() && !!liveParent();
  const shownMedia = () => (showingOriginal() ? liveParent() : media());
  const toggleParent = (action: "star" | "hide") => {
    const p = liveParent();
    if (!p || rating.held(p)) return;
    const next = p.verdict === action ? "neutral" : action;
    setParentVerdicts((all) => ({ ...all, [p.id]: next }));
    if (action === "star") rating.star(p);
    else rating.hide(p);
  };

  // Full Screen lasts from card to card until it is left.
  useDismiss(
    () => bare() && !!card(),
    () => setBare(false),
  );
  // What lies over the media shows, except in Full Screen.
  const controls = () => !bare();
  let tap: number | undefined;
  const dropTap = () => {
    clearTimeout(tap);
    tap = undefined;
  };
  onCleanup(dropTap);
  const tapImage = (e: MouseEvent) => {
    if (tap === undefined) {
      tap = window.setTimeout(() => {
        tap = undefined;
        setBare((b) => !b);
      }, DOUBLE_TAP);
      return;
    }
    dropTap();
    if (showingOriginal()) {
      const p = liveParent()!;
      if (rating.held(p)) return;
      const on = p.verdict !== "star";
      toggleParent("star");
      burst(e.clientX, e.clientY, on);
      return;
    }
    const on = !liked();
    setLiked(on);
    burst(e.clientX, e.clientY, on);
  };

  let stack: StackControl | undefined, bar: HTMLDivElement | undefined;
  const reset = () => {
    dropTap();
    setLiked(false);
    setOriginal(false);
  };
  const judge = (action: Verdict, reason?: Reason) => {
    const c = card();
    if (!c || showingOriginal()) return;
    if (props.hold) return stack?.settle();
    const judged = { liked: liked(), reason };
    stack?.fly(FLINGS[action]);
    reset();
    props.onJudge(c, action, judged);
  };
  onSettled(() => void props.control?.({ accept: () => !showingOriginal() && judge("accept") }));
  /** A picture zooms in the viewer, which opens over the deck. */
  const zoom = () => {
    const m = shownMedia();
    if (m?.kind === "image") openViewer(m);
  };
  /** Two fingers spreading on the card zoom it. */
  const pinch = (el: HTMLDivElement) => {
    const fingers = new Map<number, { x: number; y: number }>();
    let span = 0;
    const gap = () => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a!.x - b!.x, a!.y - b!.y);
    };
    const at = (e: PointerEvent) => fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    el.addEventListener("pointerdown", (e) => {
      // A finger lifted off the card is never heard, so a new touch starts afresh.
      if (e.isPrimary) fingers.clear();
      at(e);
      if (fingers.size === 2) span = gap();
    });
    el.addEventListener("pointermove", (e) => {
      if (!fingers.has(e.pointerId)) return;
      at(e);
      if (fingers.size !== 2 || gap() - span < PINCH) return;
      fingers.clear();
      zoom();
    });
    for (const end of ["pointerup", "pointercancel"] as const)
      el.addEventListener(end, (e) => fingers.delete(e.pointerId));
  };
  /** Shows the comparison's unjudged side before or after the one shown, stopping at the ends. */
  const side = (by: number) => {
    const s = card()?.sides;
    if (!s) return;
    for (let i = s.shown + by; s.all[i]; i += by) if (!s.all[i]!.judged) return s.pick(i);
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
  // Once the top card has settled, warm image cards past the mounted stack so swiping stays instant.
  let warmed = false;
  createEffect(
    () => {
      if (!props.active) {
        warmed = false;
        return [];
      }
      if (rested()) warmed = true;
      if (!warmed) return [];
      return props.cards
        .slice(DEPTH, DEPTH + 8)
        .flatMap((c) => (c.media?.kind === "image" ? [c.media] : []));
    },
    (ahead) => warmDeckImages(ahead),
  );
  const pullDetails = (el: HTMLDivElement) => {
    bar = el;
    drag(el, {
      start: () => !!card() && !!props.details,
      // The bar follows an upward pull a little, then settles back as it lets go.
      move: (d) => {
        el.style.transition = "none";
        el.style.translate = d.axis === "y" && d.y < 0 ? `0 ${d.y / 4}px` : "";
      },
      end: (d) => {
        el.style.transition = el.style.translate = "";
        if (d.axis === "y" && d.y < 0 && flung(d.y, d.vy, 40)) setDetails(true);
      },
      cancel: () => {
        el.style.transition = el.style.translate = "";
      },
    });
  };
  const report = () => {
    const m = shownMedia();
    if (!m) return;
    if (!showingOriginal()) setLiked(false);
    openReport(m);
  };

  /** A card's face: the top one live, the rest as they arrived. */
  const face = (
    c: () => DeckCard,
    role: () => Role,
    moving: () => boolean,
    rested: () => boolean,
  ) => {
    const top = () => role() === "top";
    // Loading, starting or stopping a clip stalls WebKit's frames, so clips stay as they are while a card moves,
    // except leaving cards and cards flipped to Original stop immediately so hidden videos never play audio.
    const playing = createMemo<boolean>(
      (was) =>
        props.active &&
        role() !== "leaving" &&
        !(top() && original()) &&
        (moving() ? !!was : top()),
    );
    const loaded = createMemo<boolean>(
      (was) => props.active && (!!was || (!moving() && (top() || (role() === "next" && rested())))),
    );
    const asOriginal = () => top() && original() && !!c().parent;
    return (
      <CardFace
        playing={playing()}
        loaded={loaded()}
        priority={top() ? "high" : "low"}
        title={asOriginal() ? (c().parentTitle ?? c().title) : c().title}
        caption={asOriginal() ? (c().parentCaption ?? "") : c().caption}
        media={c().media}
        bare={top() ? bare() : role() !== "leaving"}
        alone={bare() && (top() || role() === "leaving")}
        controls={controls()}
        onImageTap={tapImage}
        onWhy={() => setDetails(true)}
      >
        {/* The original stays decoded over the result, so Original shows it at once; video originals play only while shown. */}
        <Show when={c().parent}>
          {(p) => (
            <div
              class={[
                "absolute inset-0 bg-surface",
                top() && original() ? "pointer-events-auto" : "pointer-events-none opacity-0",
              ]}
              onClick={(e) => tapImage(e)}
            >
              <Still media={p()} priority="low" />
              <Show when={p().kind !== "image" && loaded()}>
                <Clip
                  media={p()}
                  active={props.active && top() && original()}
                  controls={controls()}
                  alone={bare() && top()}
                />
              </Show>
            </div>
          )}
        </Show>
        <Show when={controls() && c().source && !asOriginal()}>
          {(source) => <MixBadge source={source()} onOpen={() => setDetails(true)} />}
        </Show>
        <Show when={top()}>
          <Corners
            sides={c().sides}
            video={c().media?.kind === "video"}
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
    // The card sits on the media gutter, in Dream and in Review alike.
    <div class="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
      {/* Full Screen takes the whole screen, over Studio's own bars. */}
      <div
        ref={pinch}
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
          cards={props.cards}
          control={(c) => (stack = c)}
          onRested={setRested}
          locked={showingOriginal()}
          stamps={{ right: props.review ? "Skipped." : "Kept.", left: "Not This.", down: "Liked." }}
          bar={() => bar}
          // A card that left the top mid-drag, as an Undo or refetch can make it, springs back unjudged.
          onFling={(to, id) => (id === card()?.id ? judge(VERDICTS[to]) : stack?.settle())}
          onDetails={() => props.details && setDetails(true)}
          face={face}
        />
        <Show when={bare() && card()}>
          {/* Full Screen covers the top bar, so a notification shows over the card's top edge. */}
          <NoticeSlot class="pointer-events-auto absolute inset-x-3 top-(--safe-top) z-(--layer-raised) nest-bar bg-chrome [--nest-radius:9999px] px-3 text-on-media" />
        </Show>
        <Show when={card() && props.details}>
          {(render) =>
            render()({
              get card() {
                return card()!;
              },
              get media() {
                return shownMedia();
              },
              get original() {
                return showingOriginal();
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
        data-page-swipe
        class={[
          "@container relative flex shrink-0 touch-pan-x justify-center pt-2 transition-[translate] duration-(--duration-base) ease-(--ease-out) dock-area",
          { hidden: bare() || !card() },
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
          active={props.active}
          review={props.review}
          original={showingOriginal()}
          disabled={
            !card() ||
            (showingOriginal() ? !!liveParent() && rating.held(liveParent()!) : !!props.hold)
          }
          acceptDisabled={showingOriginal()}
          mediaId={shownMedia()?.id}
          menus={shownMedia() ? props.menus?.(shownMedia()!) : undefined}
          liked={showingOriginal() ? liveParent()?.verdict === "star" : liked()}
          disliked={showingOriginal() ? liveParent()?.verdict === "hide" : false}
          canUndo={props.canUndo}
          onUndo={props.onUndo}
          dislike={(r) => (showingOriginal() ? toggleParent("hide") : judge("dislike", r))}
          like={() => (showingOriginal() ? toggleParent("star") : judge("like"))}
          accept={() => !showingOriginal() && judge("accept")}
          report={report}
        />
      </div>
      <Show when={props.active}>
        <DeckKeys
          accept={() => !showingOriginal() && judge("accept")}
          like={() => (showingOriginal() ? toggleParent("star") : judge("like"))}
          dislike={() => (showingOriginal() ? toggleParent("hide") : judge("dislike"))}
          undo={props.onUndo}
          canUpscale={() => {
            const m = shownMedia();
            return !!m && !!props.menus?.(m)?.upscaleNow;
          }}
          upscale={() => {
            const m = shownMedia();
            if (m) props.menus?.(m)?.upscaleNow?.();
          }}
          review={props.review}
          back={() => setBare(false)}
          chrome={() => setBare((b) => !b)}
          details={props.details ? () => setDetails(true) : undefined}
          side={side}
          canZoom={() => shownMedia()?.kind === "image"}
          zoom={zoom}
        />
      </Show>
    </div>
  );
}
