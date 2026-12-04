import { Kbd, Text, useMantineTheme } from "@mantine/core";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { DreamPassReason } from "../../../../shared/dream";
import { failure, post } from "../../api";
import { darkScheme } from "../../theme";
import type { MediaItem } from "../../types";
import { ActionBarSurface } from "../../ui/ActionBar";
import { LoadingState } from "../../ui/LoadingState";
import { layerAbove } from "../../ui/popupClicks";
import { usePhone, useTouch } from "../../ui/usePhone";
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
import { ViewerDetails } from "../gallery/ViewerDetails";
import { useGenerationActions } from "../generation/GenerationProvider";
import { useOpenComposer } from "../generation/openComposer";
import { queueQuery } from "../generation/Queue";
import type { Verdict } from "./choices";
import { type DeckCard, cardIds, cardMembers, deckCards, deckPrefetch } from "./deck";
import { CardExtras, type CardView, DreamCard } from "./DreamCard";
import { DreamSuggestions } from "./DreamSuggestions";
import { DreamVideo, DreamVideoSlots, useDreamPlayback, useVideoSlots } from "./DreamVideo";
import { DreamWhy } from "./DreamWhy";
import {
  type DreamItem,
  type DreamMedia,
  dreamItemPath,
  dreamQuery,
  libraryReviewPath,
  pairAnswerPath,
  setAnswerPath,
} from "./queries";
import { type Direction, type Fly, useCardSwipe } from "./useCardSwipe";
import { DeckUndo, VerdictButton, VerdictPill } from "./VerdictPill";
import {
  type DeckVerdict,
  type Judgement,
  deckJudgement,
  passTakesReason,
  verdictNames,
} from "./verdicts";

import viewerClasses from "../gallery/MediaViewer.module.css";
import classes from "./DreamPage.module.css";

export type { Judgement } from "./verdicts";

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
      if (judgement.passReason)
        return post("/api/dream/pass", {
          ids: cardIds(judgement.card),
          reason: judgement.passReason,
        });
      if (judgement.card.kind === "pair") {
        return post(pairAnswerPath(judgement.card.pairId), {
          answer: judgement.verdict,
          ...(judgement.superLike && { like: true }),
          ...("likedSides" in judgement && judgement.likedSides && { liked: judgement.likedSides }),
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
          ...(verdict !== "keep" && { rating: verdict === "like" ? "liked" : "disliked" }),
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
    mutationFn: async ({ card, verdict }: Judgement) => {
      if (card.kind === "library")
        return post(libraryReviewPath(card.item), {
          reviewed: false,
          ...(verdict !== "keep" && { rating: card.item.rating ?? null }),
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

const directions: Record<DeckVerdict, Direction> = { pass: "left", accept: "right", like: "up" };
const swipeVerdicts: Record<Direction, DeckVerdict> = { left: "pass", right: "accept", up: "like" };
const keyVerdicts: Record<string, DeckVerdict> = { x: "pass", f: "like", a: "accept" };

/** What each verdict does to the card as it stands, for its tooltip. */
function verdictDescriptions(card: DeckCard, picked: number[], liked: number[]) {
  const multi = card.kind === "pair" || card.kind === "set";
  const rating = card.kind === "library";
  return {
    pass: liked.length
      ? "Keep the Liked & Pass the Rest"
      : passTakesReason(card)
        ? "Hold to Add a Reason"
        : rating
          ? "Rate Disliked"
          : "Dislike Every Image",
    like: rating
      ? "Rate Liked"
      : !multi
        ? "Keep, Like and Teach Dream"
        : picked.length
          ? "Keep & Like the Picked, Pass the Rest"
          : card.kind === "pair"
            ? "Keep & Like the Side Shown, Pass the Rest"
            : "Keep the Set & Like the Image Shown",
    accept: rating
      ? "Keep Unrated"
      : !multi
        ? "Keep Unrated and Teach Dream"
        : picked.length
          ? "Keep the Picked & Pass the Rest"
          : "Keep Every Image Unrated",
  };
}

/**
 * The Dream view: the top card on a black stage, the next one waiting behind it, and the verdict
 * pill below. Buttons, keys and swipes judge the top card; Undo steps back through the session.
 * Gallery Review rates existing results through the same view.
 */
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
}: {
  items: DreamItem[];
  setDecided: Dispatch<SetStateAction<Set<string>>>;
  history: Judgement[];
  setHistory: Dispatch<SetStateAction<Judgement[]>>;
  returnItems: (items: DreamItem[]) => void;
  libraryItems?: MediaItem[];
  onLibraryJudged?: () => void;
  libraryWaiting?: boolean;
  media: DreamMedia;
  empty: ReactNode;
}) {
  const phone = usePhone();
  const touch = useTouch();
  const theme = useMantineTheme();
  const recordView = useRecordGalleryView();
  const root = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<DeckCard>();
  const [restoredLibrary, setRestoredLibrary] = useState<string>();
  const [view, setView] = useState<CardView & { key: string }>();
  const [bare, setBare] = useState(false);
  const [details, setDetails] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [originalFor, setOriginalFor] = useState<string>();
  const fly = useRef<Fly | null>(null);
  const busy = useRef(false);
  /** Puts a card back on the deck, after a failed verdict or an Undo, with its side and picks. */
  const restore = (judgement: Judgement) => {
    const { card } = judgement;
    if (card.kind === "library") setRestoredLibrary(card.key);
    setCurrent(card);
    setView({
      key: card.key,
      side: judgement.side ?? 0,
      picked: judgement.picked ?? [],
      liked: judgement.liked ?? [],
      solo: false,
      bare: false,
      keyboard: false,
    });
    setDecided((previous) => {
      const next = new Set(previous);
      for (const id of cardIds(card)) next.delete(id);
      return next;
    });
  };
  const judge = useJudge((_card, judgement) => {
    setHistory((previous) => previous.filter((entry) => entry !== judgement));
    restore(judgement);
  }, onLibraryJudged);
  const takeBack = useUndo(
    (judgement) => {
      decide(judgement.card);
      setHistory((previous) => [...previous, judgement]);
    },
    (card) => decide(card),
  );
  // The two cards shown and the four after the top one, which load ahead.
  const libraryCards: DeckCard[] = (libraryItems || [])
    .slice(0, 6)
    .map((item) => ({ kind: "library", key: item.id, item }));
  const coming = libraryItems
    ? current?.kind === "library" &&
      (current.key === restoredLibrary || libraryItems.some((item) => item.id === current.key))
      ? [current, ...libraryCards.filter((card) => card.key !== current.key)].slice(0, 6)
      : libraryCards
    : deckCards(items, { depth: 6, media, current });
  const [top, next] = coming;
  if (top !== current) setCurrent(top);
  const cardView: CardView =
    top && view?.key === top.key ? { ...view, bare } : { ...defaultView, bare };
  const members = top ? cardMembers(top) : [];
  const side = Math.min(cardView.side, Math.max(0, members.length - 1));
  const picked = cardView.picked;
  const liked = cardView.liked;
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
  const showingOriginal = Boolean(original && originalFor === top?.key);
  usePrefetchResultSuggestions(top?.kind === "library" ? top.item : undefined, libraryItems);
  const slots = useVideoSlots();
  const videos = showingOriginal ? [] : members.filter((item) => item.type === "video");
  const shownItem = members[side] as DreamItem | undefined;
  const playback = useDreamPlayback(
    slots,
    videos.map(({ id }) => id),
    top?.key,
    shownItem?.type === "video" ? shownItem.id : videos[0]?.id,
    bare,
  );
  const prefetch = deckPrefetch(coming);
  const originalImage = original && mediaSource(original).displayUrl;
  usePrefetchImages(originalImage ? [originalImage, ...prefetch.images] : prefetch.images, 10);
  usePrefetchVideos(prefetch.videos, 3);
  const swipe = useCardSwipe({
    enabled: Boolean(top),
    bare,
    fly,
    onSwipe: (direction) => void act(swipeVerdicts[direction]),
    // With the media alone, down brings the card back and up opens Details, which desktop docks
    // beside the card.
    onPull: (direction) => {
      if (bare && (direction === "down" || !phone)) setBare(false);
      if (!bare || direction === "up") setDetails(true);
    },
  });
  // A new top card starts still, the next one hidden behind it.
  useLayoutEffect(() => swipe.reset(), [top?.key]);

  const update = (change: Partial<CardView>) => {
    if (!top) return;
    setView({ ...cardView, side, ...change, key: top.key });
  };
  const setSide = (next: number) =>
    update({ side: Math.max(0, Math.min(members.length - 1, next)) });
  function togglePick(index: number) {
    if (!top || (top.kind !== "pair" && top.kind !== "set") || busy.current) return;
    const has = picked.includes(index);
    // A two-way comparison keeps one pick; picking the other side moves it.
    const next = has
      ? picked.filter((entry) => entry !== index)
      : top.items.length === 2
        ? [index]
        : [...picked, index];
    update({ picked: next });
  }
  // A two-way comparison keeps one pick, so only sets and three-way comparisons pick every side.
  const canPickAll = (top?.kind === "pair" || top?.kind === "set") && top.items.length > 2;
  /** Picks every side, or none once all are picked. */
  function pickAll() {
    if (!canPickAll || busy.current) return;
    update({ picked: picked.length === members.length ? [] : members.map((_, index) => index) });
  }
  /** Likes a side on its own, keeping the card until its verdict; again takes the Like back. */
  function toggleLike(index: number) {
    if (!top || (top.kind !== "pair" && top.kind !== "set") || busy.current) return;
    update({
      liked: liked.includes(index) ? liked.filter((entry) => entry !== index) : [...liked, index],
    });
  }
  function toggleBare() {
    // Hiding the chrome removes any focused control in it; the view keeps the shortcuts working.
    if (!bare) root.current?.focus({ preventScroll: true });
    setBare(!bare);
  }

  /** Takes the card off the deck. */
  function decide(card: DeckCard) {
    setRestoredLibrary(undefined);
    setCurrent(undefined);
    setDecided((previous) => {
      const next = new Set(previous);
      for (const id of cardIds(card)) next.add(id);
      return next;
    });
  }
  /** Takes back the top card's last side Like, or else puts the last judged card back on top. */
  function undo() {
    if (busy.current) return;
    if (liked.length) return update({ liked: liked.slice(0, -1) });
    const last = history.at(-1);
    if (!last) return;
    setHistory((previous) => previous.slice(0, -1));
    const { card } = last;
    if (card.kind === "dream") returnItems([card.item]);
    else if (card.kind === "pair" || card.kind === "set") returnItems(card.items);
    restore(last);
    takeBack.mutate(last);
  }
  /** Flies the top card out its way, then sends the verdict, which Undo can take back. */
  async function act(verdict: DeckVerdict, reason?: DreamPassReason, custom?: Judgement) {
    if (!top || busy.current) return;
    busy.current = true;
    try {
      await fly.current?.(directions[verdict]);
      const judgement = custom ?? deckJudgement(top, verdict, { side, picked, liked, reason });
      decide(top);
      judge.mutate(judgement);
      setHistory((previous) => [...previous, judgement]);
      setDetails(false);
      setOriginalFor(undefined);
    } finally {
      busy.current = false;
    }
  }
  /** Escape steps back: Details, then one side alone, then media alone. */
  function stepBack() {
    if (details) setDetails(false);
    else if (cardView.solo && !phone) update({ solo: false });
    else if (bare) setBare(false);
    else return false;
    return true;
  }
  function respond(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true'], [role='slider']"))
      return;
    const key = event.key.toLowerCase();
    if (event.metaKey || event.ctrlKey) {
      if (key === "a" && !event.shiftKey && canPickAll) {
        event.preventDefault();
        pickAll();
      }
      return;
    }
    const multi = members.length > 1;
    if (key === "escape") {
      if (stepBack()) event.preventDefault();
      return;
    }
    if (key === "?") return setShortcuts(!shortcuts);
    if (event.shiftKey) return;
    if (key === "u") return undo();
    if (key === "c") return toggleBare();
    if (key === "d") return setDetails(!details);
    if (!top) return;
    const verdict = keyVerdicts[key];
    if (verdict) {
      event.preventDefault();
      if (!event.repeat) void act(verdict);
    } else if (multi && (key === "arrowleft" || key === "arrowright")) {
      event.preventDefault();
      update({
        side: Math.max(0, Math.min(members.length - 1, side + (key === "arrowright" ? 1 : -1))),
        keyboard: true,
      });
    } else if (multi && /^[1-9]$/.test(key) && Number(key) <= members.length)
      togglePick(Number(key) - 1);
    else if (multi && key === " ") {
      event.preventDefault();
      togglePick(side);
    } else if (multi && key === "z" && !phone) update({ solo: !cardView.solo });
  }
  const respondRef = useRef(respond);
  respondRef.current = respond;
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!layerAbove(root.current, event)) respondRef.current(event);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!top)
    return (
      <>
        {libraryWaiting ? <LoadingState fill label="Loading Results" /> : empty}
        {history.length > 0 && (
          <div
            role="group"
            aria-label={libraryItems ? "Rating Actions" : "Dream Actions"}
            className={classes.emptyUndo}
          >
            <DeckUndo disabled={false} onClick={undo} />
          </div>
        )}
      </>
    );
  const names = verdictNames(top, side, picked, liked);
  const multi = members.length > 1;
  const solo = phone || cardView.solo || !multi;
  const count = members.length;
  const hint =
    !phone && !touch && multi ? (
      <Text size="xs" c="dimmed" className={classes.hint}>
        {picked.length ? (
          picked.length < count ? (
            `Accept passes the other ${count - picked.length === 1 ? "one" : count - picked.length}`
          ) : (
            "All picked"
          )
        ) : (
          <>
            {solo ? "" : "Click or "}
            <Kbd size="xs">1</Kbd>–<Kbd size="xs">{count}</Kbd> to pick ·{" "}
            {solo ? (
              <>
                <Kbd size="xs">Esc</Kbd> side by side
              </>
            ) : (
              <>
                <Kbd size="xs">Z</Kbd> one at a time
              </>
            )}
          </>
        )}
      </Text>
    ) : undefined;
  const detailsItem = (showingOriginal ? original! : shownItem!) as DreamItem;
  const cardProps = {
    phone,
    setSide,
    togglePick,
    pickAll: canPickAll ? pickAll : undefined,
    toggleLike,
    setSolo: (index: number) => update({ side: index, solo: true }),
    toggleBare,
    details: { opened: details, toggle: () => setDetails(!details) },
  };
  return (
    <DreamVideoSlots.Provider value={slots}>
      <div
        ref={root}
        tabIndex={-1}
        className={classes.view}
        data-bare={bare || undefined}
        data-mantine-color-scheme="dark"
        style={darkScheme(theme)}
      >
        <div className={`${viewerClasses.layout} ${classes.row}`}>
          <div className={classes.stage}>
            {next && (
              <DreamCard
                key={next.key}
                card={next}
                top={false}
                names={verdictNames(next, 0, [])}
                label={cardLabel(next, false)}
                {...cardProps}
              />
            )}
            <DreamCard
              key={top.key}
              card={top}
              top
              view={{ ...cardView, side }}
              names={names}
              label={cardLabel(top, true)}
              original={top.kind === "dream" || top.kind === "library" ? original : undefined}
              showOriginal={{
                shown: showingOriginal,
                set: (shown) => setOriginalFor(shown ? top.key : undefined),
              }}
              swipe={swipe}
              playback={playback}
              hint={hint}
              extras={
                !phone && (
                  <CardExtras
                    toggleBare={toggleBare}
                    shortcuts={shortcuts}
                    setShortcuts={setShortcuts}
                  />
                )
              }
              onDisplayed={recordView}
              {...cardProps}
            />
            {bare && (
              <ActionBarSurface aria-label="Full Screen Rating" className={classes.bareLike}>
                <VerdictButton
                  verdict="like"
                  label={names.like}
                  description={verdictDescriptions(top, picked, liked).like}
                  onClick={() => void act("like")}
                />
              </ActionBarSurface>
            )}
          </div>
          {!phone && details && (
            <ViewerDetails
              item={detailsItem}
              opened={details}
              hidden={bare}
              phone={false}
              close={() => setDetails(false)}
            >
              {!showingOriginal && (
                <DreamWhy
                  item={detailsItem}
                  question={top.kind === "pair" ? top.question : undefined}
                />
              )}
            </ViewerDetails>
          )}
        </div>
        <div className={classes.dock} hidden={bare}>
          <VerdictPill
            card={top}
            item={shownItem}
            names={names}
            descriptions={verdictDescriptions(top, picked, liked)}
            act={(verdict, reason) => void act(verdict, reason)}
            undo={undo}
            canUndo={history.length > 0 || liked.length > 0}
            takesReason={passTakesReason(top) && !liked.length}
            assistant={
              <DreamSuggestions
                card={top}
                side={side}
                onMore={() => {
                  // More Like This keeps the result and asks Dream for more of it.
                  if (top.kind === "dream")
                    void act("like", undefined, { card: top, verdict: "more" });
                }}
              />
            }
          />
        </div>
      </div>
      {phone && (
        <ViewerDetails item={detailsItem} opened={details} phone close={() => setDetails(false)}>
          {!showingOriginal && (
            <DreamWhy
              item={detailsItem}
              question={top.kind === "pair" ? top.question : undefined}
            />
          )}
        </ViewerDetails>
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

const defaultView: CardView = {
  side: 0,
  picked: [],
  liked: [],
  solo: false,
  bare: false,
  keyboard: false,
};
