import { ActionIcon, Group, Text, Tooltip, UnstyledButton } from "@mantine/core";
import type { ReactNode } from "react";

import { icons } from "../../ui/icons";
import { SelectAll } from "../../ui/SelectAll";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { VideoPlayButton } from "../gallery/VideoPlayButton";
import { ViewerMetadata, ViewerTitle } from "../gallery/ViewerChrome";
import type { MediaPicture } from "../gallery/ViewerPicture";
import { useProfiles } from "../generation/composer/models";
import { CardPane } from "./CardPane";
import { inputsOf, isMulti, memberName, sourceLabels } from "./cards";
import { CardThumbnails } from "./CardThumbnails";
import type { DeckCard } from "./deck";
import type { Original } from "./DeckParts";
import { resultHeading } from "./heading";
import { deckShortcuts } from "./shortcuts";
import type { useDreamCardMotion } from "./useDreamCardMotion";
import type { useDreamPlayback } from "./useDreamPlayback";
import type { DeckVerdict } from "./verdicts";

import classes from "./Deck.module.css";
import cardClasses from "./DreamCard.module.css";

/** What the top card shows: its side, its picks, one side at a time, and media alone. */
export interface CardView {
  side: number;
  picked: number[];
  /** Sides liked on their own, in the order liked, so Undo takes the last back. */
  liked: number[];
  solo: boolean;
  bare: boolean;
  keyboard: boolean;
}

export const restingView: CardView = {
  side: 0,
  picked: [],
  liked: [],
  solo: false,
  bare: false,
  keyboard: false,
};

/** Why the card is here: what kind of card it is, then what it explores or compares. */
function cardReason(card: DeckCard, item: MediaPicture) {
  const dream = card.card;
  const prompt = item.media.prompt.trim();
  if (!dream)
    return {
      headline: "From your gallery",
      detail: prompt.toLowerCase() === card.title.toLowerCase() ? "" : prompt,
    };
  const source = sourceLabels[dream.source] ?? "";
  if (card.kind === "set")
    return {
      headline: `Set of ${card.members.length} · ${card.title}`,
      detail: dream.reason || source,
    };
  return {
    headline: [source, inputsOf(dream).project].filter(Boolean).join(" · ") || "New idea",
    detail: dream.reason,
  };
}

/**
 * One card: the title and metadata in a row above its media, never over it, the stamps a swipe
 * gives, and the caption row under the media saying why it is here. Desktop shows a set side by side; phones and `solo` show one side at a time, picked on the media or the strip.
 */
export function DreamCard({
  card,
  top,
  view = restingView,
  phone,
  names,
  label,
  swipe,
  playback,
  original,
  extras,
  hint,
  onDisplayed,
  setSide,
  togglePick,
  pickAll,
  toggleLike,
  setSolo,
  toggleBare,
  details,
}: {
  card: DeckCard;
  top: boolean;
  view?: CardView;
  phone: boolean;
  names: Record<DeckVerdict, string>;
  label: string;
  swipe?: ReturnType<typeof useDreamCardMotion>;
  playback?: ReturnType<typeof useDreamPlayback>;
  /** The image the result was made from, shown in its place while chosen. */
  original?: Original;
  extras?: ReactNode;
  hint?: ReactNode;
  onDisplayed?: (item: MediaPicture) => void;
  setSide: (side: number) => void;
  togglePick: (side: number) => void;
  /** Picks every side, or none once all are picked. */
  pickAll?: () => void;
  toggleLike?: (side: number) => void;
  setSolo: (side: number) => void;
  toggleBare: () => void;
  details: { opened: boolean; toggle: () => void };
}) {
  const { profiles } = useProfiles();
  const multi = isMulti(card);
  const members = original?.shown ? [original.picture] : card.members;
  const solo = phone || view.solo || members.length === 1;
  const side = multi ? Math.min(view.side, members.length - 1) : 0;
  const reason = cardReason(card, members[side]!);
  // Docked Details carries the title itself.
  const showInfo = !view.bare && (!details.opened || phone);
  const marks = members.map((_, index) => memberName(index));
  const heading = resultHeading(members[side]!, profiles);
  return (
    <div
      ref={top ? swipe?.ref : undefined}
      className={classes.card}
      data-depth={top ? 0 : 1}
      data-solo={solo || undefined}
      data-keyboard={view.keyboard || undefined}
      role="group"
      aria-roledescription="card"
      aria-label={label}
      aria-hidden={top ? undefined : true}
      inert={!top}
      {...(top && swipe?.handlers)}
    >
      {showInfo && (
        <div className={classes.head} role="group" aria-label="Result Header">
          <ViewerTitle heading={heading} truncate />
          <ViewerMetadata heading={heading} />
        </div>
      )}
      <div className={classes.media}>
        <div className={classes.panes}>
          {members.map((member, index) => (
            <CardPane
              key={member.id}
              member={member}
              index={index}
              top={top}
              current={index === side}
              solo={solo}
              multi={multi}
              label={multi ? memberName(index) : ""}
              picked={view.picked.includes(index)}
              liked={view.liked.includes(index)}
              bare={view.bare}
              onDisplayed={original?.shown ? undefined : onDisplayed}
              togglePick={togglePick}
              toggleLike={toggleLike}
              setSolo={setSolo}
              toggleBare={toggleBare}
            />
          ))}
        </div>
        {top && (
          <>
            <span className={cardClasses.stamp} data-stamp="left" aria-hidden>
              {names.dislike}
            </span>
            <span className={cardClasses.stamp} data-stamp="right" aria-hidden>
              {names.keep}
            </span>
            <span className={cardClasses.stamp} data-stamp="up" aria-hidden>
              {names.like}
            </span>
          </>
        )}
        {top && playback?.progress}
        {top && playback?.play && <VideoPlayButton play={playback.play} />}
      </div>
      <div className={classes.cap} role="group" aria-label="Result Caption">
        <UnstyledButton
          className={classes.caption}
          aria-label="Generation Details"
          aria-expanded={top ? details.opened : undefined}
          onClick={details.toggle}
        >
          <Group gap={4} wrap="nowrap" miw={0}>
            <Text size="xs" lh={1.25} fw={700} truncate>
              {reason.headline}
            </Text>
            <icons.details size={14} className={classes.captionIcon} aria-hidden />
          </Group>
          {reason.detail && (
            <Text size="xs" lh={1.25} c="dimmed" lineClamp={2}>
              {reason.detail}
            </Text>
          )}
        </UnstyledButton>
        {top && hint}
        {top && pickAll && (
          <SelectAll
            className={classes.pickAll}
            data-no-swipe
            selected={view.picked.length === members.length || (view.picked.length > 0 && "mixed")}
            onClick={pickAll}
          />
        )}
        {multi && solo ? (
          <CardThumbnails
            members={members}
            marks={marks}
            side={side}
            picked={view.picked}
            liked={view.liked}
            names={marks}
            setSide={setSide}
            togglePick={togglePick}
            label="Members"
          />
        ) : (
          original && (
            <CardThumbnails
              members={[original.picture, card.members[0]!]}
              side={original.shown ? 0 : 1}
              names={["Original", "Current"]}
              setSide={(index) => original.show(index === 0)}
              label="Image Versions"
            />
          )
        )}
        {top && playback?.controls}
        {top && extras}
      </div>
    </div>
  );
}

/** The desktop caption row's own controls: the shortcuts and media alone. */
export function CardExtras({
  keep,
  toggleBare,
  shortcutsId,
  shortcuts,
  setShortcuts,
}: {
  /** The deck's third answer, whose key the shortcuts list. */
  keep: "Accept" | "Skip";
  toggleBare: () => void;
  shortcutsId: string;
  shortcuts: boolean;
  setShortcuts: (opened: boolean) => void;
}) {
  return (
    <Group gap={2} wrap="nowrap" data-no-swipe>
      <ShortcutsPopover
        id={shortcutsId}
        shortcuts={deckShortcuts(keep)}
        opened={shortcuts}
        setOpened={setShortcuts}
        position="top-end"
      />
      <Tooltip label="Media Alone (C)">
        <ActionIcon variant="subtle" color="gray" aria-label="Media Alone" onClick={toggleBare}>
          <icons.preview size={18} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}
