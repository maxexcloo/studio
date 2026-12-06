import { useMantineTheme } from "@mantine/core";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { darkScheme } from "../../theme";
import { ActionBarSurface } from "../../ui/ActionBar";
import { useFullScreenLayer } from "../../ui/FullScreenLayer";
import { LoadingState } from "../../ui/LoadingState";
import { usePhone } from "../../ui/usePhone";
import { usePrefetchImages, usePrefetchVideos } from "../../ui/usePrefetch";
import { ViewerDetails } from "../gallery/ViewerDetails";
import { useProfiles } from "../generation/composer/models";
import type { PassReason } from "./cards";
import { type DeckCard, deckPrefetch } from "./deck";
import { DeckHint, cardLabel, useMarkDisplayed } from "./DeckParts";
import { CardExtras, DreamCard } from "./DreamCard";
import { DreamVideo, DreamVideoSlots, useVideoSlots } from "./DreamVideo";
import { DreamWhy } from "./DreamWhy";
import { resultHeading } from "./heading";
import { useCardAssistant } from "./useCardAssistant";
import { useDeckKeys } from "./useDeckKeys";
import { useDeckView } from "./useDeckView";
import { type Direction, type Fly, useDreamCardMotion } from "./useDreamCardMotion";
import { useDreamPlayback } from "./useDreamPlayback";
import { useJudge, useUndoJudgement } from "./useJudgements";
import { DeckUndo, VerdictButton, VerdictPill } from "./VerdictPill";
import {
  type DeckVerdict,
  type Judgement,
  passTakesReason,
  verdictDescriptions,
  verdictNames,
} from "./verdicts";

import classes from "./Deck.module.css";
import pill from "./VerdictPill.module.css";

const directions: Record<DeckVerdict, Direction> = { pass: "left", accept: "right", like: "up" };
const swipeVerdicts: Record<Direction, DeckVerdict> = { left: "pass", right: "accept", up: "like" };

/**
 * The deck: the top card on a black stage, the next one waiting behind it, and the verdict pill
 * below. Buttons, keys and swipes judge the top card; Undo steps back through the session. Dream
 * deals its cards through it and Gallery Review the gallery's unrated results.
 */
export function DreamDeck({
  cards,
  waiting = false,
  empty,
  history,
  setHistory,
  setDecided,
}: {
  /** The cards still to judge, in order. */
  cards: DeckCard[];
  /** More cards are loading. */
  waiting?: boolean;
  empty: ReactNode;
  history: Judgement[];
  setHistory: Dispatch<SetStateAction<Judgement[]>>;
  /** Takes cards off the deck by key, or puts them back. */
  setDecided: Dispatch<SetStateAction<Set<string>>>;
}) {
  const phone = usePhone();
  const theme = useMantineTheme();
  const { profiles } = useProfiles();
  const root = useRef<HTMLDivElement>(null);
  const fly = useRef<Fly | null>(null);
  const busy = useRef(false);
  // The card on top stays there while the deck changes under it.
  const [current, setCurrent] = useState<string>();
  const pinned = cards.find((card) => card.key === current);
  const coming = (pinned ? [pinned, ...cards.filter((card) => card !== pinned)] : cards).slice(
    0,
    6,
  );
  const [top, next] = coming;
  if (top && top.key !== current) setCurrent(top.key);
  const deck = useDeckView(top, root, busy);
  const { side, picked, liked, bare, details, held } = deck;
  const shown = top?.members[side];
  const decide = (card: DeckCard, decided: boolean) =>
    setDecided((previous) => {
      const change = new Set(previous);
      if (decided) change.add(card.key);
      else change.delete(card.key);
      return change;
    });
  const restore = (judgement: Judgement) => {
    setCurrent(judgement.card.key);
    deck.restore(judgement.card, judgement);
    decide(judgement.card, false);
  };
  const judge = useJudge((judgement) => {
    setHistory((previous) => previous.filter((entry) => entry !== judgement));
    restore(judgement);
  });
  const takeBack = useUndoJudgement((judgement) => {
    decide(judgement.card, true);
    setHistory((previous) => [...previous, judgement]);
  });
  const onDisplayed = useMarkDisplayed();
  const slots = useVideoSlots();
  const videos = top?.members.filter((item) => item.type === "video") ?? [];
  const playback = useDreamPlayback(
    slots,
    videos.map(({ id }) => id),
    top?.key,
    shown?.type === "video" ? shown.id : videos[0]?.id,
    bare,
  );
  const prefetch = deckPrefetch(coming);
  usePrefetchImages(prefetch.images, 10);
  usePrefetchVideos(prefetch.videos, 3);
  const swipe = useDreamCardMotion({
    enabled: Boolean(top),
    bare,
    fly,
    onSwipe: (direction) => void act(swipeVerdicts[direction]),
    // With the media alone, down brings the card back and up opens Details, which desktop docks
    // beside the card.
    onPull: (direction) => {
      if (bare && (direction === "down" || !phone)) deck.setBare(false);
      if (!bare || direction === "up") deck.setDetails(true);
    },
  });
  // A new top card starts still, the next one hidden behind it.
  useLayoutEffect(() => swipe.reset(), [top?.key]);

  /** Takes back the top card's last side Like, or else puts the last judged card back on top. */
  function undo() {
    if (busy.current) return;
    if (liked.length) return deck.update({ liked: liked.slice(0, -1) });
    const last = history.at(-1);
    if (!last) return;
    setHistory((previous) => previous.slice(0, -1));
    restore(last);
    takeBack.mutate(last);
  }
  /** Flies the top card out its way, then sends the judgement, which Undo can take back. */
  async function act(action: Judgement["action"], reason?: PassReason) {
    if (!top || busy.current || held) return;
    busy.current = true;
    try {
      await fly.current?.(
        action === "more" || action === "variations" ? "right" : directions[action],
      );
      const judgement: Judgement = { card: top, action, reason, side, picked, liked };
      decide(top, true);
      setCurrent(undefined);
      judge.mutate(judgement);
      setHistory((previous) => [...previous, judgement]);
      deck.setDetails(false);
    } finally {
      busy.current = false;
    }
  }
  const assistant = useCardAssistant(top, side, (action) => void act(action));
  useFullScreenLayer(root, Boolean(top && bare));
  const shortcutsId = useDeckKeys({ top, root, deck, phone, undo, act });
  const rating = cards[0]?.kind === "library" || history.at(-1)?.card.kind === "library";
  if (!top || !shown)
    return (
      <>
        {waiting ? <LoadingState fill label="Loading Results" /> : empty}
        {history.length > 0 && (
          <div
            role="group"
            aria-label={rating ? "Rating Actions" : "Dream Actions"}
            className={pill.emptyUndo}
          >
            <DeckUndo disabled={false} onClick={undo} />
          </div>
        )}
      </>
    );
  const names = verdictNames(top, side, picked, liked);
  const descriptions = verdictDescriptions(top, picked, liked);
  const why = top.card && <DreamWhy card={top.card} media={shown.media.id} />;
  const cardProps = {
    phone,
    setSide: deck.setSide,
    togglePick: deck.togglePick,
    pickAll: deck.canPickAll ? deck.pickAll : undefined,
    toggleLike: deck.toggleLike,
    setSolo: (index: number) => deck.update({ side: index, solo: true }),
    toggleBare: deck.toggleBare,
    details: { opened: details, toggle: () => deck.setDetails(!details) },
  };
  return (
    <DreamVideoSlots.Provider value={slots}>
      <div
        ref={deck.ref}
        tabIndex={-1}
        className={classes.view}
        role={bare ? "dialog" : undefined}
        aria-modal={bare || undefined}
        aria-label={bare ? "Dream Full Screen" : undefined}
        data-full-screen-layer={bare || undefined}
        data-bare={bare || undefined}
        data-mantine-color-scheme="dark"
        style={darkScheme(theme)}
      >
        <div className={classes.row}>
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
              view={deck.view}
              names={names}
              label={cardLabel(top, true)}
              swipe={swipe}
              playback={playback}
              hint={<DeckHint card={top} picked={picked} solo={phone || deck.view.solo} />}
              extras={
                !phone && (
                  <CardExtras
                    toggleBare={deck.toggleBare}
                    shortcutsId={shortcutsId}
                    shortcuts={deck.shortcuts}
                    setShortcuts={deck.setShortcuts}
                  />
                )
              }
              onDisplayed={onDisplayed}
              {...cardProps}
            />
            {bare && (
              <ActionBarSurface aria-label="Full Screen Rating" className={classes.bareLike}>
                <VerdictButton
                  verdict="like"
                  label={names.like}
                  description={descriptions.like}
                  disabled={held}
                  onClick={() => void act("like")}
                />
              </ActionBarSurface>
            )}
          </div>
          {!phone && details && (
            <ViewerDetails
              heading={resultHeading(shown, profiles)}
              opened={details}
              hidden={bare}
              phone={false}
              close={() => deck.setDetails(false)}
            >
              {why}
            </ViewerDetails>
          )}
        </div>
        <div className={pill.dock} hidden={bare}>
          <VerdictPill
            card={top}
            item={shown.media}
            names={names}
            descriptions={descriptions}
            act={(verdict, reason) => void act(verdict, reason)}
            held={held}
            undo={undo}
            canUndo={history.length > 0 || liked.length > 0}
            takesReason={passTakesReason(top) && !liked.length}
            assistant={assistant.control}
          />
        </div>
      </div>
      {phone && (
        <ViewerDetails
          heading={resultHeading(shown, profiles)}
          opened={details}
          phone
          close={() => deck.setDetails(false)}
        >
          {why}
        </ViewerDetails>
      )}
      {assistant.dialogs}
      {videos.map((item) => (
        <DreamVideo key={item.id} item={item} slots={slots} onDisplayed={() => onDisplayed(item)} />
      ))}
    </DreamVideoSlots.Provider>
  );
}
