import {
  ActionIcon,
  Button,
  Group,
  Kbd,
  Switch,
  Text,
  Tooltip,
  useMantineTheme,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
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
import type { MediaItem } from "../../../../shared/media";
import { darkScheme } from "../../theme";
import { ActionBarSurface } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { layerAbove } from "../../ui/popupClicks";
import { usePhone, useTouch } from "../../ui/usePhone";
import { usePrefetchImages, usePrefetchVideos } from "../../ui/usePrefetch";
import { useRemembered } from "../auth/useRemembered";
import { mediaSource } from "../gallery/mediaSource";
import { galleryItemQuery, useRecordGalleryView } from "../gallery/queries";
import { usePrefetchResultSuggestions } from "../gallery/usePrefetchResultSuggestions";
import { ViewerDetails } from "../gallery/ViewerDetails";
import { type DeckCard, cardIds, cardMembers, deckCards, deckPrefetch } from "./deck";
import { CardExtras, type CardView, DreamCard } from "./DreamCard";
import { DreamSuggestions } from "./DreamSuggestions";
import { DreamVideo, DreamVideoSlots, useDreamPlayback, useVideoSlots } from "./DreamVideo";
import { DreamWhy } from "./DreamWhy";
import { type DreamItem, type DreamMedia } from "./queries";
import { type Direction, type Fly, useCardSwipe } from "./useCardSwipe";
import { useJudge, useUndoJudgement } from "./useJudgements";
import { DeckUndo, VerdictPill } from "./VerdictPill";
import {
  type DeckVerdict,
  type Judgement,
  deckJudgement,
  memberJudgement,
  passTakesReason,
  verdictNames,
} from "./verdicts";

import viewerClasses from "../gallery/MediaViewer.module.css";
import classes from "./DreamPage.module.css";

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
const arrowVerdicts: Record<string, DeckVerdict> = {
  arrowleft: "pass",
  arrowright: "accept",
  arrowup: "like",
};
const memberNames = { pass: "Pass", like: "Like", accept: "Accept" };
const memberDescriptions = {
  pass: "Pass This Result",
  like: "Like & Keep This Result",
  accept: "Keep This Result Unrated",
};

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
 * pill floating over it. Buttons, keys and swipes judge the top card; Undo steps back through the session.
 * Gallery Review rates existing results through the same view.
 */
export function DreamDeck({
  items,
  titleTarget,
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
  titleTarget?: HTMLElement | null;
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
  const [rateMembers, setRateMembers] = useRemembered("dream-rate-each", false);
  const [originalFor, setOriginalFor] = useState<string>();
  const fly = useRef<Fly | null>(null);
  const busy = useRef(false);
  /** Puts a card back on the deck, after a failed verdict or an Undo, with its side and picks. */
  const restore = (judgement: Judgement) => {
    const { card, memberRatings } = judgement;
    if (card.kind === "library") setRestoredLibrary(card.key);
    setCurrent(card);
    setView({
      key: card.key,
      side: memberRatings?.at(-1)?.side ?? judgement.side ?? 0,
      memberRatings: memberRatings?.slice(0, -1) ?? [],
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
  const takeBack = useUndoJudgement(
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
  const memberRatings = cardView.memberRatings;
  const multi = members.length > 1;
  const rateEach = multi && rateMembers;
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
    bare: bare && !rateEach,
    fly,
    onSwipe: (direction) => {
      const verdict = swipeVerdicts[direction];
      if (rateEach) return rateMember(verdict);
      if (busy.current) return false;
      void act(verdict);
      return true;
    },
    // With the media alone, down brings the card back and up opens Details, which desktop docks
    // beside the card.
    onPull: (direction) => {
      if (bare && direction === "down") toggleBare();
      else setDetails(true);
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
  const canPickAll = !rateEach && members.length > 2;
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
    root.current?.focus({ preventScroll: true });
    setDetails(false);
    setShortcuts(false);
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
    const lastMember = memberRatings.at(-1);
    if (lastMember)
      return update({ side: lastMember.side, memberRatings: memberRatings.slice(0, -1) });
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
  function rateMember(verdict: DeckVerdict) {
    if (!top || busy.current) return false;
    const ratings = [...memberRatings, { side, verdict }];
    const rated = new Set(ratings.map((rating) => rating.side));
    const unrated = members.map((_, index) => index).filter((index) => !rated.has(index));
    const nextSide = unrated.find((index) => index > side) ?? unrated[0];
    if (nextSide !== undefined) {
      update({ side: nextSide, memberRatings: ratings });
      return false;
    }
    void act(verdict, undefined, {
      ...memberJudgement(top, ratings),
      picked,
      liked,
      memberRatings: ratings,
    });
    return true;
  }
  /** Escape steps back: Details, then one side alone, then media alone. */
  function stepBack() {
    if (details) setDetails(false);
    else if (!rateEach && cardView.solo && !phone) update({ solo: false });
    else if (bare) toggleBare();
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
    const verdict = keyVerdicts[key] ?? (rateEach ? arrowVerdicts[key] : undefined);
    if (verdict) {
      event.preventDefault();
      if (!event.repeat) {
        if (rateEach) rateMember(verdict);
        else void act(verdict);
      }
    } else if (!rateEach && multi && (key === "arrowleft" || key === "arrowright")) {
      event.preventDefault();
      update({
        side: Math.max(0, Math.min(members.length - 1, side + (key === "arrowright" ? 1 : -1))),
        keyboard: true,
      });
    } else if (multi && /^[1-9]$/.test(key) && Number(key) <= members.length) {
      const index = Number(key) - 1;
      if (rateEach) setSide(index);
      else togglePick(index);
    } else if (!rateEach && multi && key === " ") {
      event.preventDefault();
      togglePick(side);
    } else if (!rateEach && multi && key === "z" && !phone) update({ solo: !cardView.solo });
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
  const names = rateEach ? memberNames : verdictNames(top, side, picked, liked);
  const solo = phone || cardView.solo || !multi;
  const count = members.length;
  const hint =
    !rateEach && !phone && !touch && multi ? (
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
  const detailPanel = !phone && details && (
    <ViewerDetails
      item={detailsItem}
      opened={details}
      phone={false}
      close={() => setDetails(false)}
    >
      {!showingOriginal && (
        <DreamWhy item={detailsItem} question={top.kind === "pair" ? top.question : undefined} />
      )}
    </ViewerDetails>
  );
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
                view={{ ...defaultView, bare }}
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
              view={{ ...cardView, side, solo: rateEach || cardView.solo }}
              rateEach={rateEach}
              ratingMode={
                multi && (
                  <Group gap="xs" wrap="wrap" ml="auto" data-no-swipe>
                    <Switch
                      size="xs"
                      label="Rate Each"
                      checked={rateEach}
                      onChange={(event) => setRateMembers(event.currentTarget.checked)}
                    />
                    {rateEach && (
                      <Text c="dimmed" size="xs">
                        ← Pass · ↑ Like · → Accept
                      </Text>
                    )}
                  </Group>
                )
              }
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
                !bare && (
                  <CardExtras
                    atTop={!!titleTarget}
                    phone={phone}
                    toggleBare={toggleBare}
                    rateEach={rateEach}
                    shortcuts={shortcuts}
                    setShortcuts={setShortcuts}
                  />
                )
              }
              fullScreenActions={
                bare && (
                  <ActionBarSurface
                    aria-label="Full Screen Controls"
                    className={classes.fullScreenControls}
                  >
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      color="gray"
                      leftSection={<ChevronLeft size={16} />}
                      onClick={toggleBare}
                    >
                      Back to Deck
                    </Button>
                    <Tooltip label="Details">
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        aria-label="Generation Details"
                        aria-expanded={details}
                        onClick={() => setDetails(!details)}
                      >
                        <icons.details size={18} />
                      </ActionIcon>
                    </Tooltip>
                    {!phone && (
                      <CardExtras
                        rateEach={rateEach}
                        shortcuts={shortcuts}
                        setShortcuts={setShortcuts}
                      />
                    )}
                  </ActionBarSurface>
                )
              }
              titleTarget={titleTarget}
              onDisplayed={recordView}
              {...cardProps}
            />
            <div className={classes.dock}>
              <VerdictPill
                card={top}
                item={shownItem}
                names={names}
                descriptions={
                  rateEach ? memberDescriptions : verdictDescriptions(top, picked, liked)
                }
                act={(verdict, reason) => {
                  if (rateEach) rateMember(verdict);
                  else void act(verdict, reason);
                }}
                undo={undo}
                canUndo={history.length > 0 || liked.length > 0 || memberRatings.length > 0}
                takesReason={!rateEach && passTakesReason(top) && !liked.length}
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
          {detailPanel}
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
  memberRatings: [],
  solo: false,
  bare: false,
  keyboard: false,
};
