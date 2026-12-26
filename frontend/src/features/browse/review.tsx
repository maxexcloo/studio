import type { JSX } from "@solidjs/web";
import { Check, Expand, Info, Shrink, Undo2 } from "lucide";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";

import { useDismiss } from "../../lib/back";
import { drag, flung } from "../../lib/drag";
import { play, releaseVideo } from "../../lib/play";
import { watchSeen } from "../../lib/seen";
import { SHORTCUTS, withKeys } from "../../lib/shortcuts";
import { saveSound, sound } from "../../lib/sound";
import { desktop } from "../../lib/viewport";
import { ActionBar, ActionButton, BarDivider } from "../../ui/action-bar";
import { DeckKeys } from "../../ui/deck-keys";
import type { Fling } from "../../ui/deck-release";
import { DEPTH, Stack, type Role, type StackControl } from "../../ui/deck-stack";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { LoadingSign, useLoading } from "../../ui/loading-sign";
import { NoticeSlot } from "../../ui/notice-slot";
import { Sheet } from "../../ui/sheet";
import { MEDIA_CONTROL, VideoControls } from "../../ui/video-controls";
import { BarAction } from "./bar-action";
import { firstPart, reviewMoreRows, type Offer } from "./offer";
import { MoreMenu } from "./offer-bar";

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

const FILL_CROP = 0.15;
const PINCH = 40;
const fills = (card: Pick<BrowseCard, "width" | "height">, box: number) => {
  const ratio = card.width && card.height ? card.width / card.height : 0;
  return box > 0 && ratio > 0 && 1 - Math.min(ratio / box, box / ratio) <= FILL_CROP;
};

const revealed = (on: boolean) =>
  on
    ? "transition-opacity duration-(--duration-base)"
    : "pointer-events-none opacity-0 transition-opacity duration-(--duration-base) group-has-focus-visible/media:pointer-events-auto group-has-focus-visible/media:opacity-100";

const Light = (props: { to: Fling; class: string }) => (
  <span
    data-fling={props.to}
    aria-hidden="true"
    class={[
      "pointer-events-none absolute rounded-(--field-radius) opacity-0 will-change-transform transition-opacity duration-(--duration-fast)",
      props.class,
    ]}
  />
);

/** Keeps ahead-of-stack image cards decoding in the background while the deck rests. */
const MAX_WARMED_REVIEW = 500;
const warmedUrls = new Set<string>();
function warmBrowseImages(cards: readonly BrowseCard[]) {
  for (const card of cards) {
    if (card.kind !== "image" || !card.url || warmedUrls.has(card.url)) continue;
    if (warmedUrls.size >= MAX_WARMED_REVIEW) warmedUrls.delete(warmedUrls.values().next().value!);
    warmedUrls.add(card.url);
    const img = new Image();
    img.fetchPriority = "low";
    img.decoding = "async";
    img.src = card.url;
  }
}

/** A video on a Browse Review card, sharing mute and play-while-seen with Dream and the viewer. */
function BrowseClip(props: {
  card: BrowseCard;
  active: boolean;
  controls: boolean;
  fill?: boolean;
  alone?: boolean;
}) {
  let video!: HTMLVideoElement;
  const [mounted, setMounted] = createSignal<HTMLVideoElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const [framed, setFramed] = createSignal(false, { ownedWrite: true });
  const [seen, setSeen] = createSignal(true, { ownedWrite: true });
  const on = createMemo(() => props.active && seen());
  const load = useLoading();
  createEffect(
    () => [props.card.url, props.card.stream] as const,
    ([url, stream], was) => {
      const native = !!stream && !!video.canPlayType("application/vnd.apple.mpegurl");
      video.src = native ? stream : url;
      if (was && untrack(on)) play(video);
    },
  );
  onCleanup(() => releaseVideo(video));
  createEffect(on, (now) => {
    if (now) {
      if (video.currentTime) video.currentTime = 0;
      play(video);
    } else video.pause();
  });
  return (
    <>
      <video
        ref={(v) => {
          video = v;
          setMounted(v);
          load.video(v);
          onCleanup(watchSeen(v, setSeen));
        }}
        preload="auto"
        muted={sound.muted}
        loop
        playsinline
        onPlaying={() => setFramed(true)}
        class={[
          "absolute inset-0 size-full",
          props.fill ? "object-cover" : "object-contain",
          { "opacity-0": !framed() },
        ]}
      />
      <Show when={on() && load.loading()}>
        <LoadingSign class="top-3 right-3" />
      </Show>
      <Show when={mounted()}>
        {(v) => (
          <VideoControls
            video={v()}
            muted={sound.muted}
            onMute={(muted) => saveSound({ muted })}
            skipTaps={false}
            class={revealed(props.controls)}
            lift={props.alone ? "mb-(--safe-bottom)" : undefined}
          />
        )}
      </Show>
    </>
  );
}

/** A card face matching Dream and Gallery Review: header with Details, smart-fit media and Full Screen toggle. */
function BrowseCardFace(props: {
  card: BrowseCard;
  top: boolean;
  playing: boolean;
  loaded: boolean;
  bare: boolean;
  alone: boolean;
  controls: boolean;
  onTap: () => void;
  onDetails: () => void;
  onToggleAlone: () => void;
}) {
  const [box, setBox] = createSignal(0, { ownedWrite: true });
  let sizes: ResizeObserver | undefined;
  const measure = (el: HTMLDivElement) => {
    if (el.clientHeight) setBox(el.clientWidth / el.clientHeight);
    sizes = new ResizeObserver(([e]) => {
      const { inlineSize, blockSize } = e!.contentBoxSize[0]!;
      setBox(blockSize ? inlineSize / blockSize : 0);
    });
    sizes.observe(el);
  };
  onCleanup(() => sizes?.disconnect());
  const load = useLoading();
  const fill = () => fills(props.card, box());
  const full = () => (props.card.kind === "image" ? props.card.url : props.card.thumbnail);
  return (
    <div class="flex size-full flex-col gap-1">
      <button
        type="button"
        aria-label="Details"
        data-page-swipe
        onClick={() => props.onDetails()}
        class={[
          "flex h-10 w-full shrink-0 items-center gap-2 rounded-sm pointer-coarse:min-h-11 px-(--media-text-inset) text-left text-sm transition-opacity duration-(--duration-base) focus-visible:status-focused",
          { "pointer-events-none opacity-0": props.bare, hidden: props.alone },
        ]}
      >
        <span class="min-w-0 flex-1">
          <span class="block truncate font-semibold">{props.card.title}</span>
          <Show when={props.card.subtitle}>
            <span class="block truncate text-xs text-muted">{props.card.subtitle}</span>
          </Show>
        </span>
        <Icon of={Info} class="size-5 shrink-0 text-muted" />
      </button>
      <div
        ref={measure}
        class={[
          "group/media relative min-h-0 flex-1 overflow-hidden",
          props.alone ? "bg-media" : "bg-surface shadow-raised md:rounded-lg",
        ]}
      >
        <div class="absolute inset-0" onClick={() => props.onTap()}>
          {/* Thumbnail stays under the full picture so cards never flash blank while loading. */}
          <Show when={props.card.thumbnail && props.card.thumbnail !== full()}>
            <img
              src={props.card.thumbnail}
              alt=""
              aria-hidden="true"
              draggable="false"
              class={[
                "pointer-events-none absolute inset-0 size-full select-none",
                fill() ? "object-cover" : "object-contain",
              ]}
            />
          </Show>
          <img
            ref={(img) => {
              if (img.complete && img.naturalWidth > 0) load.image.onLoad();
            }}
            onLoad={(e) => {
              load.image.onLoad();
              void e.currentTarget.decode().catch(() => {});
            }}
            onError={(e) => {
              load.image.onError();
              e.currentTarget.hidden = true;
            }}
            src={full()}
            alt={props.card.title}
            draggable="false"
            decoding="async"
            fetchpriority={props.top ? "high" : "low"}
            class={["relative size-full select-none", fill() ? "object-cover" : "object-contain"]}
          />
          <Show when={props.top && props.card.kind === "image" && load.loading()}>
            <LoadingSign class="top-3 right-3" />
          </Show>
          <Show when={props.card.kind === "video" && props.loaded}>
            <BrowseClip
              card={props.card}
              active={props.playing}
              controls={props.controls}
              fill={fill()}
              alone={props.alone}
            />
          </Show>
        </div>
        <Show when={props.top}>
          <button
            type="button"
            data-no-swipe
            aria-label={props.alone ? "Leave Full Screen" : "Full Screen"}
            title={withKeys(
              props.alone ? "Leave Full Screen" : "Full Screen",
              SHORTCUTS.Deck.alone.keys,
            )}
            onClick={() => props.onToggleAlone()}
            class={[
              MEDIA_CONTROL,
              "absolute top-3 right-3 z-(--layer-raised)",
              revealed(props.controls),
            ]}
          >
            <Icon of={props.alone ? Shrink : Expand} class="size-5" />
          </button>
        </Show>
      </div>
    </div>
  );
}

/**
 * Shared swipe-deck Review for Civitai and Reddit listings. Deals unjudged items from the active
 * listing, feeding Like (save) and Dislike (hide) into Taste learning while keeping Skip
 * session-only and Undo instant.
 */
export function BrowseReview<T extends BrowseCard>(props: {
  items: T[];
  /** Listing scope: changing it clears session skips and Undo history. */
  scope: string;
  empty: JSX.Element;
  active: boolean;
  onLow?: () => void;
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

  // Also watch props.items.length so a fetched page with 0 unjudged items still asks for the next page.
  createEffect(
    () => [cards().length, props.items.length] as const,
    ([n]) => {
      if (n < 15) props.onLow?.();
    },
  );
  createEffect(card, (top) => props.onTop?.(top));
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
    (ahead) => warmBrowseImages(ahead),
  );

  const zoom = () => {
    const c = card();
    if (c?.kind === "image") props.onZoom?.(c);
  };
  const pinch = (el: HTMLDivElement) => {
    const fingers = new Map<number, { x: number; y: number }>();
    let span = 0;
    const gap = () => {
      const [a, b] = [...fingers.values()];
      return Math.hypot(a!.x - b!.x, a!.y - b!.y);
    };
    const at = (e: PointerEvent) => fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    el.addEventListener("pointerdown", (e) => {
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
  const pullDetails = (el: HTMLDivElement) => {
    bar = el;
    drag(el, {
      start: () => !!card(),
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
    return (
      <BrowseCardFace
        card={c()}
        top={top()}
        playing={playing()}
        loaded={loaded()}
        bare={top() ? bare() : role() !== "leaving"}
        alone={bare() && (top() || role() === "leaving")}
        controls={controls()}
        onTap={() => setBare((b) => !b)}
        onDetails={() => setDetails(true)}
        onToggleAlone={() => setBare((b) => !b)}
      />
    );
  };

  return (
    <div class="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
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
        ref={pullDetails}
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
                  <MoreMenu items={() => reviewMoreRows(offer())} />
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
