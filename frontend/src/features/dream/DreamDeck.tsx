import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Group,
  SegmentedControl,
  Text,
  Tooltip,
} from "@mantine/core";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { letter } from "../../../../shared/compare";
import type { DreamPairSide, DreamPassReason, PairVerdict } from "../../../../shared/dream";
import { failure, post } from "../../api";
import type { MediaItem } from "../../types";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { layerAbove } from "../../ui/popupClicks";
import { usePhone, useSideways, useTouch } from "../../ui/usePhone";
import { usePrefetchImages, usePrefetchVideos } from "../../ui/usePrefetch";
import { mediaSource } from "../gallery/mediaSource";
import {
  galleryItemQuery,
  galleryKey,
  galleryReviewKey,
  useRecordGalleryView,
} from "../gallery/queries";
import { mediaDraft } from "../gallery/useMediaAction";
import { usePrefetchResultSuggestions } from "../gallery/usePrefetchResultSuggestions";
import { useGenerationActions } from "../generation/GenerationProvider";
import { useOpenComposer } from "../generation/openComposer";
import { queueQuery } from "../generation/Queue";
import { type Choice, type Verdict, verdictLabels } from "./choices";
import { type DeckCard, type PairDeckCard, cardIds, deckCards, deckPrefetch } from "./deck";
import { DeckButtons, DeckUndo } from "./DeckButtons";
import { DeckMedia } from "./DeckMedia";
import { CardText, DreamPreview } from "./DreamPreview";
import { DreamSuggestions } from "./DreamSuggestions";
import { DreamVideo, DreamVideoSlots, useDreamPlayback, useVideoSlots } from "./DreamVideo";
import { PairContent } from "./PairCard";
import {
  type DreamItem,
  type DreamMedia,
  type PairAnswer,
  type SetOverride,
  type SetOverrides,
  comparisonVotes,
  dreamItemPath,
  dreamQuery,
  libraryReviewPath,
  pairAnswerPath,
  setAnswerPath,
} from "./queries";
import { type Direction, type Fly, SwipeCard } from "./SwipeCard";

import classes from "./DreamPage.module.css";

type SingleCard = Exclude<DeckCard, PairDeckCard>;
/** The deck's verdicts, the ways their cards fly. */
const directions: Record<string, Direction> = {
  discard: "left",
  keep: "right",
  like: "up",
  more: "up",
};
const comparisonSwipes: Record<Direction, PairAnswer> = {
  left: "neither",
  right: "both",
  up: "both",
  down: "neither",
};
const answerDirections: Record<PairAnswer, Direction> = {
  a: "left",
  b: "right",
  c: "right",
  both: "right",
  neither: "left",
};
const keyDirections: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};
export type Judgement = (
  | {
      card: SingleCard;
      verdict: Verdict;
      likedId?: string;
      overrides?: SetOverrides;
      fromComparison?: PairDeckCard;
    }
  | { card: PairDeckCard; verdict: PairVerdict; marked?: DreamPairSide[] }
) & { passReason?: DreamPassReason; superLike?: true };

/**
 * Sends a verdict: Dream results move to the gallery or, disliked, out of sight; gallery images
 * teach, and a Like or Dislike rates them too. A card whose item has gone since it was drawn
 * just leaves the deck; other failures put it back.
 */
export function useJudge(
  onFailed: (card: DeckCard, judgement: Judgement) => void,
  onLibraryJudged?: () => void,
) {
  const client = useQueryClient();
  const openComposer = useOpenComposer();
  const { setDraft } = useGenerationActions();
  return useMutation({
    mutationFn: async (judgement: Judgement) => {
      if (judgement.passReason && judgement.card.kind !== "library")
        return post("/api/dream/pass", {
          ids: cardIds(judgement.card),
          reason: judgement.passReason,
          ...("fromComparison" in judgement &&
            judgement.fromComparison && { shownPairId: judgement.fromComparison.pairId }),
        });
      if (judgement.card.kind === "pair") {
        return post(pairAnswerPath(judgement.card.pairId), {
          answer: judgement.verdict,
          ...(judgement.superLike && { like: true }),
        });
      }
      if (judgement.card.kind === "set")
        return post(setAnswerPath(judgement.card.setId), {
          ids: cardIds(judgement.card),
          verdict: judgement.verdict,
          ...("likedId" in judgement && judgement.likedId && { likedId: judgement.likedId }),
          ...("overrides" in judgement &&
            judgement.overrides && { overrides: judgement.overrides }),
        });
      const { item } = judgement.card;
      const verdict = judgement.verdict as Verdict;
      if (judgement.card.kind === "library")
        return post(libraryReviewPath(item), {
          reviewed: true,
          ...(verdict !== "keep" &&
            (!judgement.passReason || judgement.passReason === "taste") && {
              rating: verdict === "like" ? "liked" : "disliked",
            }),
        });
      if (verdict === "discard") return post(dreamItemPath(item, "discard"));
      if (verdict === "more") return post(dreamItemPath(item, "more"));
      if (verdict === "variations") {
        await post(dreamItemPath(item, "variations"));
        return client.invalidateQueries({ queryKey: queueQuery.queryKey });
      }
      if (judgement.superLike) return post(dreamItemPath(item, "super-like"));
      // Liking an unseen result keeps it (backend/domain/dream.ts).
      if (verdict === "like")
        return post("/api/gallery/favorite", { ids: [item.id], rating: "liked" });
      const prepared = verdict === "refine" ? await mediaDraft(item, verdict, client) : undefined;
      await post(dreamItemPath(item, "keep"));
      if (prepared) {
        setDraft(prepared.draft);
        openComposer(prepared.draft.input.kind);
      }
    },
    // A verdict and its Undo run in order.
    scope: { id: "dream-judgements" },
    meta: { inlineError: true },
    onError: (error, judgement) => {
      if (gone(error)) return;
      failure(error);
      onFailed(judgement.card, judgement);
    },
    onSuccess: (_data, { card }) => {
      if (card.kind === "library") onLibraryJudged?.();
    },
    onSettled: () => refresh(client),
  });
}

const gone = (error: Error) => (error as Error & { status?: number }).status === 404;
const refresh = (client: QueryClient) =>
  Promise.all(
    [dreamQuery.queryKey, galleryKey, ["gallery-filters"]].map((queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  );

/**
 * Takes a judgement and any rating it gave back together. `onFailed` takes the card off again.
 */
function useUndo(onFailed: (judgement: Judgement) => void, onGone: (card: DeckCard) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ card, verdict, passReason }: Judgement) => {
      if (card.kind === "library")
        return post(libraryReviewPath(card.item), {
          reviewed: false,
          ...(verdict !== "keep" &&
            (!passReason || passReason === "taste") && { rating: card.item.rating ?? null }),
        });
      await post("/api/dream/undo", {
        ids: cardIds(card),
        ...(card.kind === "set" && { setId: card.setId }),
        ...(card.kind === "dream" && verdict === "like" && { rating: card.item.rating ?? null }),
      });
    },
    scope: { id: "dream-judgements" },
    meta: { inlineError: true },
    onError: (error, judgement) => {
      if (gone(error)) return onGone(judgement.card);
      failure(error);
      onFailed(judgement);
    },
    onSettled: (_data, _error, { card }) =>
      Promise.all([
        refresh(client),
        card.kind === "library" && client.invalidateQueries({ queryKey: galleryReviewKey }),
      ]),
  });
}

const cardLabel = (card: DeckCard, top: boolean) =>
  card.kind === "pair"
    ? top
      ? card.question
      : "Next Comparison"
    : card.kind === "set"
      ? top
        ? card.title
        : "Next Set"
      : `${top ? "Current" : "Next"} ${card.kind === "dream" ? "Dream" : card.item.type === "video" ? "Gallery Video" : "Gallery Image"}`;

/** The unseen deck and its preview; tapping media opens it, buttons, keys and swipes judge it. */
export function DreamDeck({
  items,
  setDecided,
  history,
  setHistory,
  returnItems,
  libraryItems,
  onLibraryJudged,
  libraryWaiting,
  media,
  empty,
  quickRating = false,
}: {
  items: DreamItem[];
  setDecided: Dispatch<SetStateAction<Set<string>>>;
  history: Judgement[];
  setHistory: Dispatch<SetStateAction<Judgement[]>>;
  returnItems: (items: DreamItem[]) => void;
  libraryItems?: MediaItem[];
  onLibraryJudged?: () => void;
  libraryWaiting: boolean;
  media: DreamMedia;
  empty: ReactNode;
  /** Gallery Review uses Dislike as its left verdict. */
  quickRating?: boolean;
}) {
  const phone = usePhone();
  const recordView = useRecordGalleryView();
  const stage = useRef<HTMLDivElement>(null);
  const touch = useTouch();
  // A phone held sideways gives the text its own scrolling column, so it shows in full.
  const sideways = useSideways();
  const [current, setCurrent] = useState<DeckCard>();
  const [restoredLibrary, setRestoredLibrary] = useState<string>();
  // The top card open in the preview, and a comparison's side shown there.
  const [viewing, setViewing] = useState<{ key: string; side: number } | null>(null);
  // The side a tap chose, outlined while its card leaves.
  const [selected, setSelected] = useState<{ key: string; side: number }>();
  const [audio, setAudio] = useState<{ key: string; side: number }>();
  const [picked, setPicked] = useState<{ key: string; side: number } | null>(null);
  const [pairDraft, setPairDraft] = useState<{ key: string; marked: DreamPairSide[] }>();
  const [setDraft, setSetDraft] = useState<{ key: string; overrides: SetOverrides }>();
  const [departing, setDeparting] = useState<string>();
  /** Puts a card back on the deck, after a failed verdict or an Undo. */
  const restore = (card: DeckCard, ids = cardIds(card)) => {
    if (card.kind === "library") setRestoredLibrary(card.key);
    setCurrent(card);
    setDecided((previous) => {
      const next = new Set(previous);
      for (const id of ids) next.delete(id);
      return next;
    });
  };
  const restoreJudgement = (judgement: Judgement) => {
    const comparison = "fromComparison" in judgement ? judgement.fromComparison : undefined;
    if (!comparison) return restore(judgement.card);
    const ids = cardIds(judgement.card);
    restore(comparison, ids);
    const side = comparison.items.findIndex(({ id }) => id === ids[0]);
    setViewing((open) => (open ? { key: comparison.key, side } : open));
  };
  const restoreDraft = (judgement: Judgement) => {
    if ("marked" in judgement && judgement.marked?.length)
      setPairDraft({ key: judgement.card.key, marked: judgement.marked });
    if ("overrides" in judgement && judgement.overrides)
      setSetDraft({ key: judgement.card.key, overrides: judgement.overrides });
  };
  const judge = useJudge((_card, judgement) => {
    setHistory((previous) => previous.filter((entry) => entry !== judgement));
    restoreJudgement(judgement);
    restoreDraft(judgement);
  }, onLibraryJudged);
  const takeBack = useUndo(
    (judgement) => {
      decide(judgement.card);
      setPairDraft((draft) => (draft?.key === judgement.card.key ? undefined : draft));
      setSetDraft((draft) => (draft?.key === judgement.card.key ? undefined : draft));
      setHistory((previous) => [...previous, judgement]);
    },
    (card) => decide(card),
  );
  // The three cards shown and the five after the top one, which load ahead.
  const libraryCards: DeckCard[] = (libraryItems || [])
    .slice(0, 6)
    .map((item) => ({ kind: "library", key: item.id, item }));
  const coming = libraryItems
    ? current?.kind === "library" &&
      (current.key === restoredLibrary || libraryItems.some((item) => item.id === current.key))
      ? [current, ...libraryCards.filter((card) => card.key !== current.key)].slice(0, 6)
      : libraryCards
    : deckCards(items, { depth: 6, media, current });
  const cards = coming.slice(0, 3);
  const [top] = cards;
  const sourceItem = top?.kind === "dream" || top?.kind === "library" ? top.item : undefined;
  const sourceId = sourceItem?.type === "image" ? sourceItem.parentItemId : undefined;
  const source = useQuery({
    ...galleryItemQuery(sourceId ?? ""),
    enabled: Boolean(sourceId),
    select: ({ item }) =>
      item.id !== sourceItem?.id && item.type === "image" && item.status === "done" && item.url
        ? item
        : undefined,
  });
  const original = source.data;
  usePrefetchResultSuggestions(top?.kind === "library" ? top.item : undefined, libraryItems);
  if (top !== current) setCurrent(top);
  const requestedSide =
    viewing?.key === top?.key
      ? (viewing?.side ?? 0)
      : selected?.key === top?.key
        ? (selected?.side ?? 0)
        : 0;
  const shown =
    top?.kind === "set" || top?.kind === "pair" ? Math.min(requestedSide, top.items.length - 1) : 0;
  const slots = useVideoSlots();
  const videoItems =
    top?.kind === "pair"
      ? top.items
      : top?.kind === "set" && viewing && shown > 0
        ? [top.item, top.items[shown]]
        : top
          ? [top.item]
          : [];
  const videos = videoItems.filter((item) => item.type === "video");
  const audioSide = audio?.key === top?.key ? (audio?.side ?? 0) : 0;
  const videoSide = viewing && (top?.kind === "pair" || top?.kind === "set") ? shown : audioSide;
  const audibleId = (top?.kind === "set" && viewing ? videos.at(-1) : videos[videoSide])?.id;
  const playback = useDreamPlayback(
    slots,
    viewing ? (audibleId ? [audibleId] : []) : videos.map(({ id }) => id),
    top?.key,
    audibleId,
  );
  const prefetch = deckPrefetch(coming);
  const originalImage = original && mediaSource(original).displayUrl;
  usePrefetchImages(originalImage ? [originalImage, ...prefetch.images] : prefetch.images, 10);
  usePrefetchVideos(prefetch.videos, 3);
  const fly = useRef<Fly | null>(null);
  const marked = pairDraft?.key === top?.key ? pairDraft?.marked : undefined;
  const previewFly = useRef<Fly | null>(null);
  const busy = useRef(false);

  /** Takes the card off the deck. */
  function decide(card: DeckCard, nextCard?: DeckCard) {
    setRestoredLibrary(undefined);
    setCurrent(nextCard);
    setDecided((previous) => {
      const next = new Set(previous);
      for (const id of cardIds(card)) next.add(id);
      return next;
    });
  }
  /** Takes the card off the deck and sends its judgement, which Undo can take back. */
  function commit(judgement: Judgement, nextCard?: DeckCard) {
    if (judgement.card.kind === "pair" && marked?.length) {
      judgement = { ...judgement, marked } as Judgement;
      setPairDraft(undefined);
    }
    if (judgement.card.kind === "set" && setDraft?.key === judgement.card.key) {
      if (Object.keys(setDraft.overrides).length)
        judgement = { ...judgement, overrides: setDraft.overrides } as Judgement;
      setSetDraft(undefined);
    }
    decide(judgement.card, nextCard);
    judge.mutate(judgement);
    setHistory((previous) => [...previous, judgement]);
  }
  /** Puts the last judged card back on top and takes its judgement back. */
  function undo() {
    const last = history.at(-1);
    if (!last || busy.current) return;
    setHistory((previous) => previous.slice(0, -1));
    setPicked(null);
    const { card } = last;
    if (card.kind === "dream") returnItems([card.item]);
    else if (card.kind === "pair" || card.kind === "set") returnItems(card.items);
    restoreJudgement(last);
    restoreDraft(last);
    takeBack.mutate(last);
  }
  /** Flies the top card out its way, on the deck or in the preview, then commits the verdict. */
  const isPass = (choice: Choice["choice"]) =>
    !quickRating && (choice === "neither" || (top?.kind !== "set" && choice === "discard"));
  async function act(choice: Choice["choice"], reason?: DreamPassReason, direction?: Direction) {
    if (!top || busy.current) return;
    const passReason = isPass(choice) ? (reason ?? "skip") : undefined;
    busy.current = true;
    const out = (viewing ? previewFly : fly).current;
    const leave = (fallback: Direction) => {
      if (!viewing && out) setDeparting(top.key);
      return out?.(direction ?? fallback);
    };
    try {
      if (top.kind === "pair") {
        const item = top.items[shown];
        if (viewing && choice === "discard" && passReason && item.type === "image") {
          const next = top.items[shown + 1] ?? top.items[shown - 1];
          return commit(
            {
              card: { kind: "dream", key: item.id, item },
              verdict: "discard",
              passReason,
              fromComparison: top,
            },
            { kind: "dream", key: next.id, item: next },
          );
        }
        const selected = choice === "like" || choice === "keep";
        const chosen =
          choice === "like-all"
            ? comparisonVotes.slice(0, top.items.length)
            : selected && viewing && marked?.length
              ? comparisonVotes.filter((side) => marked.includes(side))
              : undefined;
        if (chosen) {
          await leave(choice === "keep" ? directions.keep : directions.like);
          return commit({
            card: top,
            verdict: chosen.join("") as PairVerdict,
            ...(choice !== "keep" && { superLike: true }),
          });
        }
        const answer = selected
          ? comparisonVotes[shown]
          : choice === "discard"
            ? "neither"
            : (choice as PairAnswer);
        if (!(answer in answerDirections)) return;
        const side = comparisonVotes.findIndex((vote) => vote === answer);
        if (side >= top.items.length) return;
        if (side >= 0) setPicked({ key: top.key, side });
        await leave(directions[choice] ?? answerDirections[answer]);
        return commit({
          card: top,
          verdict: answer,
          passReason,
          ...(choice === "like" && { superLike: true }),
        });
      }
      if (!(choice in directions)) return;
      const likedId =
        top.kind === "set" && viewing && choice === "like" ? top.items[shown].id : undefined;
      await leave(directions[choice]);
      commit({
        card: top,
        verdict: choice as Verdict,
        likedId,
        passReason,
        ...(top.kind === "dream" && choice === "like" && { superLike: true }),
      });
    } finally {
      setDeparting(undefined);
      busy.current = false;
    }
  }
  /** What a swipe or arrow key in a direction means for the top card. */
  const intent = (card: DeckCard, direction: Direction): Verdict | PairAnswer | null => {
    if (card.kind !== "pair")
      return ({ left: "discard", right: "keep", up: "like", down: null } as const)[direction];
    return comparisonSwipes[direction];
  };
  /** Arrow keys judge and U or Z undoes in the deck. */
  function respond(event: KeyboardEvent) {
    if (viewing) return;
    const direction = keyDirections[event.key];
    const undoKey = event.key === "u" || event.key === "z";
    if (
      (!direction && !undoKey) ||
      event.defaultPrevented ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true'], [role='slider']"))
      return;
    if (undoKey) return undo();
    const choice = top && intent(top, direction);
    if (!choice) return;
    event.preventDefault();
    void act(choice, undefined, direction);
  }
  const respondRef = useRef(respond);
  respondRef.current = respond;
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!layerAbove(stage.current, event)) respondRef.current(event);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The preview follows the top card, opening a comparison on its first side.
  if (viewing && !top) setViewing(null);
  else if (viewing && top && viewing.key !== top.key) setViewing({ key: top.key, side: 0 });
  else if (viewing && viewing.side !== shown) setViewing({ ...viewing, side: shown });
  const open = (card: DeckCard, side = 0) => setViewing({ key: card.key, side });
  function toggleMarked(side: DreamPairSide) {
    if (top?.kind !== "pair" || busy.current) return;
    const next = marked?.includes(side)
      ? marked.filter((choice) => choice !== side)
      : [...(marked || []), side];
    setPairDraft(next.length ? { key: top.key, marked: next } : undefined);
  }
  function toggleOverride(id: string, value: SetOverride) {
    if (top?.kind !== "set" || busy.current) return;
    setSetDraft((draft) => {
      const overrides = { ...(draft?.key === top.key ? draft.overrides : undefined) };
      if (overrides[id] === value) delete overrides[id];
      else overrides[id] = value;
      return { key: top.key, overrides };
    });
  }
  /** Opens the side of a comparison pressed, or a single card. */
  const openPressed = (card: DeckCard, target: HTMLElement) =>
    open(card, Number(target.closest<HTMLElement>("[data-side]")?.dataset.side ?? 0));
  function closePreview() {
    if (!viewing || !top) return;
    const item = top.kind === "pair" ? top.items[shown] : top.item;
    // The preview mounts open, so Mantine has no opening to return focus from.
    flushSync(() => {
      if (top.kind === "pair") {
        setSelected({ key: top.key, side: shown });
        setAudio({ key: top.key, side: shown });
      }
      setViewing(null);
    });
    document
      .querySelector<HTMLElement>(`[data-depth="0"] [data-preview-id="${CSS.escape(item.id)}"]`)
      ?.focus({ preventScroll: true });
  }
  /** A card in the deck, with only its top card interactive. */
  const swipeCard = (card: DeckCard) => {
    const isTop = card === top;
    const playing = isTop && !viewing;
    const verdicts = verdictLabels(card, quickRating);
    const ratingLabel = card.kind === "library" && isTop && !quickRating;
    return (
      <SwipeCard
        key={card.key}
        depth={cards.indexOf(card)}
        play={playing ? playback.play : undefined}
        video={
          playing &&
          card.kind === "pair" &&
          videos.length > 0 && (
            <Group justify="flex-end" gap="xs" wrap="nowrap">
              <SegmentedControl
                aria-label="Comparison Audio"
                size="xs"
                value={String(audioSide)}
                onChange={(side) => setAudio({ key: card.key, side: Number(side) })}
                data={card.items.map((_, index) => ({
                  label: `Audio ${letter(index)}`,
                  value: String(index),
                }))}
              />
              {playback.controls}
            </Group>
          )
        }
        view={
          isTop && card.kind === "set" ? (
            <Button
              variant="default"
              size="compact-sm"
              data-preview-id={card.item.id}
              onClick={() => open(card)}
            >
              View Set ({card.items.length})
            </Button>
          ) : isTop && card.kind !== "pair" ? (
            <Tooltip label="View">
              <ActionIcon
                variant="default"
                aria-label="View"
                data-preview-id={card.item.id}
                onClick={() => open(card)}
              >
                <icons.preview size={16} />
              </ActionIcon>
            </Tooltip>
          ) : undefined
        }
        fly={fly}
        comparisonSize={card.kind === "pair" ? card.items.length : undefined}
        label={cardLabel(card, isTop)}
        hints={
          card.kind === "pair"
            ? {
                left: "Pass All",
                right: "Accept All",
                up: "Accept All",
                down: "Pass All",
              }
            : { left: verdicts.discard, right: verdicts.keep, up: verdicts.like }
        }
        onTap={(target) => openPressed(card, target)}
        onHold={(target) => openPressed(card, target)}
        onSwipe={(direction) => {
          const choice = intent(card, direction);
          if (!choice || card !== top || busy.current) return false;
          void act(choice, undefined, direction);
          return true;
        }}
      >
        {card.kind === "pair" ? (
          <PairContent
            card={card}
            top={isTop}
            playing={isTop}
            picked={picked?.key === card.key ? picked.side : undefined}
            shown={isTop ? shown : undefined}
            onDisplayed={playing ? recordView : undefined}
            select={(side) => setSelected({ key: card.key, side })}
            view={(side) => open(card, side)}
          />
        ) : (
          <>
            <div className={classes.media}>
              <DeckMedia
                item={card.item}
                videoSlot={isTop ? "deck" : undefined}
                alignTop={!sideways}
                onDisplayed={playing ? recordView : undefined}
              />
              {ratingLabel && (
                <Badge className={classes.label} variant="default">
                  Rate Your Library
                </Badge>
              )}
            </div>
            <CardText
              item={card.item}
              full={sideways}
              controls={playing ? playback.controls : undefined}
            />
          </>
        )}
        {playing && playback.progress}
      </SwipeCard>
    );
  };
  const undoButton = <DeckUndo disabled={!history.length} onClick={undo} />;
  if (!top)
    return (
      <>
        {libraryWaiting ? (
          <LoadingState fill label={quickRating ? "Loading Results" : "Loading Library"} />
        ) : (
          empty
        )}
        {history.length > 0 && (
          <Box
            ref={stage}
            role="group"
            aria-label={quickRating ? "Rating Actions" : "Dream Actions"}
            className={classes.buttons}
            mt="auto"
          >
            {undoButton}
          </Box>
        )}
      </>
    );
  const labels = verdictLabels(top, quickRating);
  const shownItem = top.kind === "pair" ? top.items[shown] : top.item;
  return (
    <DreamVideoSlots.Provider value={slots}>
      <div
        className={classes.stage}
        ref={stage}
        aria-hidden={!!viewing}
        inert={!!viewing}
        data-advancing={departing === top.key || undefined}
      >
        {[...cards].reverse().map(swipeCard)}
      </div>
      <DeckButtons
        card={top}
        quickRating={quickRating}
        act={(choice, reason) => void act(choice, reason)}
        hidden={!!viewing}
        leading={undoButton}
        trailing={
          !viewing && (
            <DreamSuggestions
              card={top}
              side={shown}
              onMore={() => void act("more")}
              onKeep={() => void act("keep")}
            />
          )
        }
        item={shownItem}
      />
      {!phone && !touch && (
        <Text size="xs" c="dimmed" ta="center">
          {top.kind === "pair"
            ? "← Pass All · → Accept All · U Undo"
            : `← ${labels.discard} · → ${labels.keep} · ↑ ${labels.like} · U Undo`}
        </Text>
      )}
      {viewing && (
        <DreamPreview
          card={top}
          original={sourceId && source.isPending ? null : original}
          quickRating={quickRating}
          side={shown}
          setSide={(side) => open(top, side)}
          marked={marked}
          toggleMarked={toggleMarked}
          overrides={setDraft?.key === top.key ? setDraft?.overrides : undefined}
          toggleOverride={toggleOverride}
          canUndo={history.length > 0}
          close={closePreview}
          label={cardLabel(top, true)}
          fly={previewFly}
          act={(choice, reason) => void act(choice, reason)}
          undo={undo}
          playback={playback}
        />
      )}
      {videos.map((item) => (
        <DreamVideo
          key={item.id}
          item={item}
          metadata={(libraryItems ?? items).find(({ id }) => id === item.id)}
          slots={slots}
          onDisplayed={recordView}
        />
      ))}
    </DreamVideoSlots.Provider>
  );
}
