import type { JSX } from "@solidjs/web";
import { Bookmark, Columns2, type IconNode, Images, Lightbulb, UserRound } from "lucide";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { displayUrl } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { openReport } from "../../../app/openers/report";
import { useOverViewer } from "../../../app/viewer/over";
import { useOpenViewer } from "../../../app/viewer/viewer-link";
import { useRating } from "../../../queries/media/media";
import { CardFace, Still } from "../../../ui/deck/deck-card";
import { Clip } from "../../../ui/deck/deck-clip";
import { createDeck, DeckFrame, type FaceState } from "../../../ui/deck/deck-frame";
import type { Fling } from "../../../ui/deck/deck-swipe";
import { Icon, LIKE } from "../../../ui/marks/icon";
import { MEDIA_CONTROL } from "../../../ui/media/video-controls";
import { warmDeckImages } from "../../gallery/review/image-ahead";
import { deckMedia, pinClip } from "./clip-ahead";
import { Corners, type Sides } from "./corners";
import { DeckBar } from "./deck-bar";
import type { DeckMenus } from "./menus";
import type { Reason, Verdict } from "./verdict";

type Mix = { label: string; icon: IconNode };
const GALLERY: Mix = { label: "From Your Gallery", icon: Images };
/** The sources outside New Ideas: a picture or clip of theirs, a comparison, a character or a save. */
const MIXES: Record<string, Mix> = {
  animate: GALLERY,
  change: GALLERY,
  character: { label: "Character", icon: UserRound },
  comparison: { label: "Comparison", icon: Columns2 },
  extend: GALLERY,
  love: { label: "From a Like", icon: LIKE },
  remaster: GALLERY,
  revisit: GALLERY,
  saved: { label: "From a Save", icon: Bookmark },
  series: GALLERY,
  steer: GALLERY,
};

/** A card's mix group at its media's top left: an icon, which a comparison and a character name too. It opens how and why the card was made. */
function MixBadge(props: { source: string; onOpen: () => void }) {
  const mix = () => MIXES[props.source] ?? { label: "New Ideas", icon: Lightbulb };
  return (
    <button
      type="button"
      data-no-swipe
      aria-label={mix().label}
      title={mix().label}
      onClick={(e) => {
        e.stopPropagation();
        props.onOpen();
      }}
      class={[MEDIA_CONTROL, "absolute top-3 left-3 z-(--layer-raised) gap-1.5 px-3 text-sm"]}
    >
      <Icon of={mix().icon} class="size-5 shrink-0" />
      {["character", "comparison"].includes(props.source) && (
        <span class="pr-1">{mix().label}</span>
      )}
    </button>
  );
}

const VERDICTS: Record<Fling, Verdict> = { right: "accept", left: "dislike", down: "like" };
const FLINGS: Record<Verdict, Fling> = { accept: "right", dislike: "left", like: "down" };

/** A card in the deck: Dream's cards, each result of its cards with several, and Review's gallery items all reduce to this. */
export type DeckCard = {
  id: number;
  kind: string;
  title: string;
  caption: string;
  /** Its LoRAs, strength first; "" without any. */
  loras: string;
  /** The card's one result, or none once it was deleted. */
  media?: StoreMedia;
  /** The item this one was made from, for the Original toggle. */
  parent?: StoreMedia;
  /** The original item's heading and metadata line while Original is toggled on. */
  parentTitle?: string;
  parentCaption?: string;
  parentLoras?: string;
  /** Why Dream made it, for its mix badge; Review's items have none. */
  source?: string;
  /** A comparison's sides or a card's several clips, for its switch. */
  sides?: Sides;
  /** A character's pictures, which it shows together in place of one result. */
  pictures?: Picture[];
  /** Every item its card holds, in the card's order, which a viewer over it pages through. */
  ids?: number[];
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

/**
 * Dream's and gallery Review's deck (`ui/deck/deck-frame.tsx`): judge the top card with Dislike, Like
 * or Accept. The caller turns each verdict into its own change.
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
  /**
   * Hands back Accept for the top card, as taking its result to the composer does, whether it is
   * marked liked, and the mark for pictures liked elsewhere, as animating them does.
   */
  control?: (c: {
    accept: () => void;
    liked: () => boolean;
    like: (items: StoreMedia[]) => void;
  }) => void;
}) {
  const openViewer = useOpenViewer();
  const overViewer = useOverViewer();
  const rating = useRating();
  const card = () => props.cards[0];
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

  /** Opens an item of the top card in the viewer, over the deck, among all its card holds. */
  const view = (m: StoreMedia) => {
    const ids = card()?.ids;
    openViewer(m, ids?.includes(m.id) ? ids : undefined);
  };
  /** The top card's result, while it is one of several sides. */
  const shownSide = () => (card()?.sides && !showingOriginal() ? media() : undefined);

  const deck = createDeck<DeckCard>({
    cards: () => props.cards,
    active: () => props.active,
    fullScreen: { has: () => !!shownSide(), open: () => zoom() },
    onDoubleTap: (): boolean | undefined => {
      if (!showingOriginal()) return deck.toggleLiked();
      const p = liveParent()!;
      if (rating.held(p)) return undefined;
      const on = p.verdict !== "star";
      toggleParent("star");
      return on;
    },
    warm: (ahead) =>
      warmDeckImages(ahead.flatMap((c) => (c.media?.kind === "image" ? [c.media] : []))),
    onReset: () => setOriginal(false),
    revive: (id) => props.revive?.(id)?.liked,
  });
  const judge = (action: Verdict, reason?: Reason) => {
    const c = card();
    if (!c || showingOriginal()) return;
    // A card beneath a viewer is never judged, whatever asks.
    if (props.hold || overViewer()) return deck.settle();
    const liked = deck.fly(FLINGS[action]);
    props.onJudge(c, action, { liked, reason });
  };
  /** Marks the top card, or its original, liked in place. */
  const like = (items: StoreMedia[]) => {
    const has = (m?: StoreMedia) => !!m && items.some((x) => x.id === m.id);
    const p = parent();
    if (p && has(p)) setParentVerdicts((all) => ({ ...all, [p.id]: "star" }));
    if (has(media())) deck.setLiked(true);
  };
  onSettled(
    () =>
      void props.control?.({
        accept: () => !showingOriginal() && judge("accept"),
        liked: deck.liked,
        like,
      }),
  );
  /** A picture zooms in the viewer; a clip opens there to be told from the others beside it. */
  const zoomable = () => shownSide() ?? (shownMedia()?.kind === "image" ? shownMedia() : undefined);
  const zoom = () => {
    const m = zoomable();
    if (m) view(m);
  };
  /** Shows the card's unjudged side before or after the one shown, stopping at the ends. */
  const side = (by: number) => {
    const s = card()?.sides;
    if (!s) return;
    for (let i = s.shown + by; s.all[i]; i += by) if (!s.all[i]!.judged) return s.pick(i);
  };
  createEffect(
    () => (props.active ? media() : undefined),
    (m) => {
      if (m) props.onShown?.(m);
    },
  );
  const report = () => {
    const m = shownMedia() ?? card()?.pictures?.[0]?.media;
    if (!m) return;
    if (!showingOriginal()) deck.setLiked(false);
    openReport(m);
  };

  const face = (c: () => DeckCard, { top, loaded, shared }: FaceState) => {
    // Copies loaded ahead stay while a mounted clip may play them.
    createEffect(
      () => (loaded() ? [c().media?.id, c().parent?.id] : []),
      (ids) => {
        const drops = ids.flatMap((id) => (id === undefined ? [] : [pinClip(id)]));
        return () => {
          for (const drop of drops) drop();
        };
      },
    );
    const shown = createMemo(() => c().media && deckMedia(c().media!));
    const parentShown = createMemo(() => c().parent && deckMedia(c().parent!));
    const asOriginal = () => top() && original() && !!c().parent;
    return (
      <CardFace
        {...shared}
        title={asOriginal() ? (c().parentTitle ?? c().title) : c().title}
        caption={asOriginal() ? (c().parentCaption ?? "") : c().caption}
        loras={asOriginal() ? (c().parentLoras ?? "") : c().loras}
        media={shown()}
      >
        <Show when={c().pictures}>
          {(pictures) => <Pictures of={pictures()} active={top()} onOpen={view} />}
        </Show>
        {/* The original stays decoded over the result, so Original shows it at once; video originals play only while shown. */}
        <Show when={parentShown()}>
          {(p) => (
            <div
              class={[
                "absolute inset-0 bg-surface",
                top() && original() ? "pointer-events-auto" : "pointer-events-none opacity-0",
              ]}
              onClick={(e) => deck.tapImage(e)}
            >
              <Still media={p()} priority="low" />
              <Show when={p().kind !== "image" && loaded()}>
                <Clip
                  media={p()}
                  active={props.active && top() && original()}
                  controls={deck.controls()}
                  alone={deck.bare() && top()}
                />
              </Show>
            </div>
          )}
        </Show>
        <Show when={deck.controls() && !asOriginal() && c().source}>
          {(source) => <MixBadge source={source()} onOpen={() => deck.setDetails(true)} />}
        </Show>
        <Show when={top()}>
          <Corners
            sides={c().sides}
            video={c().media?.kind === "video"}
            original={
              parent() ? { on: original(), toggle: () => setOriginal((o) => !o) } : undefined
            }
            alone={deck.bare()}
            controls={deck.controls()}
            toggleAlone={deck.toggleBare}
          />
        </Show>
      </CardFace>
    );
  };

  return (
    <DeckFrame
      deck={deck}
      empty={props.empty}
      face={face}
      onFling={(to) => judge(VERDICTS[to])}
      review={props.review}
      covered={showingOriginal() || overViewer()}
      hasDetails={!!props.details}
      sheet={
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
                return deck.details();
              },
              onOpenChange: deck.setDetails,
              onReport: report,
            })
          }
        </Show>
      }
      bar={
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
          liked={showingOriginal() ? liveParent()?.verdict === "star" : deck.liked()}
          disliked={showingOriginal() ? liveParent()?.verdict === "hide" : false}
          canUndo={props.canUndo}
          onUndo={props.onUndo}
          dislike={(r) => (showingOriginal() ? toggleParent("hide") : judge("dislike", r))}
          like={() => (showingOriginal() ? toggleParent("star") : judge("like"))}
          accept={() => !showingOriginal() && judge("accept")}
          report={report}
        />
      }
      zoom={zoom}
      keys={{
        accept: () => !showingOriginal() && judge("accept"),
        like: () => (showingOriginal() ? toggleParent("star") : judge("like")),
        dislike: () => (showingOriginal() ? toggleParent("hide") : judge("dislike")),
        undo: () => props.onUndo(),
        canUpscale: () => {
          const m = shownMedia();
          return !!m && !!props.menus?.(m)?.upscaleNow;
        },
        upscale: () => {
          const m = shownMedia();
          if (m) props.menus?.(m)?.upscaleNow?.();
        },
        side,
        canZoom: () => !!zoomable(),
      }}
    />
  );
}

/** One of a character's pictures; `whole` shows all of it rather than filling its place, which would cut off a head or feet. */
export type Picture = { label: string; whole: boolean; media: StoreMedia };

/** A character's pictures over their card, each opening in the viewer. */
const Pictures = (props: {
  of: Picture[];
  /** The card is on top, so its pictures open. */
  active: boolean;
  onOpen: (media: StoreMedia) => void;
}) => (
  <div
    role="group"
    aria-label="Pictures"
    class="absolute inset-0 grid auto-rows-fr grid-cols-2 gap-1 md:grid-cols-3"
  >
    <For each={props.of} keyed={(p) => p.media.id}>
      {(p) => (
        <button
          type="button"
          aria-label={p().label}
          disabled={!props.active}
          onClick={() => props.onOpen(p().media)}
          class="min-h-0 cursor-pointer overflow-hidden bg-default focus-visible:status-focused"
        >
          <img
            src={displayUrl(p().media)}
            alt=""
            draggable="false"
            decoding="async"
            class={["size-full select-none", p().whole ? "object-contain" : "object-cover"]}
          />
        </button>
      )}
    </For>
  </div>
);
