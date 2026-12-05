import { ActionIcon, Group, Text, Tooltip, UnstyledButton } from "@mantine/core";
import type { ReactNode } from "react";

import { icons } from "../../ui/icons";
import { SelectAll } from "../../ui/SelectAll";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { VideoPlayButton } from "../gallery/VideoPlayButton";
import type { MediaPicture } from "../gallery/ViewerPicture";
import { useProfiles } from "../generation/composer/models";
import { CardPane } from "./CardPane";
import { inputsOf, memberName, sourceLabels } from "./cards";
import { isMulti } from "./cards";
import { CardThumbnails } from "./CardThumbnails";
import { type DeckCard, sideLabel } from "./deck";
import { resultHeading } from "./heading";
import { dreamShortcuts } from "./shortcuts";
import type { useDreamCardMotion } from "./useDreamCardMotion";
import type { useDreamPlayback } from "./useDreamPlayback";
import type { DeckVerdict } from "./verdicts";

import classes from "./Deck.module.css";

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
  if (card.kind === "pair")
    return {
      headline: card.question!,
      detail: dream.reason || card.labels?.map((_, index) => sideLabel(card, index)).join(", "),
    };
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
 * One card: its media, the title and metadata over its top, the stamps a swipe gives, and the
 * caption row under the media saying why it is here. Desktop shows a comparison or set side by
 * side; phones and `solo` show one side at a time, picked on the media or the strip.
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
  const { members } = card;
  const solo = phone || view.solo || members.length === 1;
  const side = multi ? Math.min(view.side, members.length - 1) : 0;
  const reason = cardReason(card, members[side]!);
  // Docked Details carries the title itself.
  const showInfo = !view.bare && (!details.opened || phone);
  const marks = members.map((_, index) => memberName(card.kind, index));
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
              label={multi ? sideLabel(card, index) : ""}
              heading={
                showInfo && index === side
                  ? resultHeading(member, profiles, card.labels?.[index])
                  : undefined
              }
              picked={view.picked.includes(index)}
              liked={view.liked.includes(index)}
              bare={view.bare}
              onDisplayed={onDisplayed}
              togglePick={togglePick}
              toggleLike={toggleLike}
              setSolo={setSolo}
              toggleBare={toggleBare}
            />
          ))}
        </div>
        {top && (
          <>
            <span className={classes.stamp} data-stamp="left" aria-hidden>
              {names.pass}
            </span>
            <span className={classes.stamp} data-stamp="right" aria-hidden>
              {names.accept}
            </span>
            <span className={classes.stamp} data-stamp="up" aria-hidden>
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
        {multi && solo && (
          <CardThumbnails
            members={members}
            marks={marks}
            side={side}
            picked={view.picked}
            liked={view.liked}
            names={marks.map((mark) => (card.kind === "pair" ? `Side ${mark}` : mark))}
            setSide={setSide}
            togglePick={togglePick}
            label={card.kind === "pair" ? "Sides" : "Members"}
          />
        )}
        {top && playback?.controls}
        {top && extras}
      </div>
    </div>
  );
}

/** The desktop caption row's own controls: the shortcuts and media alone. */
export function CardExtras({
  toggleBare,
  shortcutsId,
  shortcuts,
  setShortcuts,
}: {
  toggleBare: () => void;
  shortcutsId: string;
  shortcuts: boolean;
  setShortcuts: (opened: boolean) => void;
}) {
  return (
    <Group gap={2} wrap="nowrap" data-no-swipe>
      <ShortcutsPopover
        id={shortcutsId}
        shortcuts={dreamShortcuts}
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
