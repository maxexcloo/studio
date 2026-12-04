import { ActionIcon, Badge, Group, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { Check, X } from "lucide-react";
import { type ReactNode, Suspense, useRef } from "react";
import { createPortal } from "react-dom";

import type { MediaItem } from "../../../../shared/media";
import { icons } from "../../ui/icons";
import { SelectAll } from "../../ui/SelectAll";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { ZoomImage } from "../gallery/lazyMedia";
import { mediaTitle, videoDuration } from "../gallery/mediaLabels";
import { mediaSource } from "../gallery/mediaSource";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import { VideoPlayButton } from "../gallery/VideoPlayButton";
import { ViewerInfo } from "../gallery/ViewerChrome";
import { type DeckCard, cardMembers, sideLabel } from "./deck";
import { DeckMedia } from "./DeckMedia";
import type { useDreamPlayback } from "./DreamVideo";
import { dreamSource } from "./DreamWhy";
import { dreamMemberShortcuts, dreamShortcuts } from "./shortcuts";
import type { useCardSwipe } from "./useCardSwipe";
import { type DeckVerdict, type MemberRating, memberName } from "./verdicts";

import classes from "./DreamPage.module.css";

/** What the top card shows: its side, its picks, one side at a time, and media alone. */
export interface CardView {
  side: number;
  picked: number[];
  /** Sides liked on their own, in the order liked, so Undo takes the last back. */
  liked: number[];
  memberRatings: MemberRating[];
  solo: boolean;
  bare: boolean;
  keyboard: boolean;
}

const restingView: CardView = {
  side: 0,
  picked: [],
  liked: [],
  memberRatings: [],
  solo: false,
  bare: false,
  keyboard: false,
};

const memberMarks = {
  accept: { label: "Accepted", icon: Check },
  like: { label: "Liked", icon: icons.like },
  pass: { label: "Passed", icon: X },
};
/** A comparison or set's sides as thumbnails: tap one to show it, the shown one again to pick it, or scrub across. */
function Thumbnails({
  card,
  members,
  side,
  picked,
  liked,
  memberRatings,
  names,
  setSide,
  togglePick,
  label,
}: {
  card: DeckCard;
  members: MediaItem[];
  side: number;
  picked?: number[];
  liked?: number[];
  memberRatings?: MemberRating[];
  names: string[];
  setSide: (side: number) => void;
  togglePick?: (side: number) => void;
  label: string;
}) {
  const scrub = useRef<{ x: number; moved: boolean } | null>(null);
  return (
    <div
      className={classes.thumbs}
      role="tablist"
      aria-label={label}
      data-no-swipe
      onPointerDown={(event) => {
        scrub.current = { x: event.clientX, moved: false };
      }}
      onPointerMove={(event) => {
        const start = scrub.current;
        if (!start || !event.buttons) return;
        if (!start.moved && Math.abs(event.clientX - start.x) < 8) return;
        start.moved = true;
        const thumb = document
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest<HTMLElement>("[data-thumb]");
        if (thumb && event.currentTarget.contains(thumb)) setSide(Number(thumb.dataset.thumb));
      }}
      onPointerUp={() => {
        // The click that follows a scrub only ends it.
        setTimeout(() => (scrub.current = null));
      }}
    >
      {members.map((item, index) => {
        const duration = videoDuration(item);
        const isPicked = picked?.includes(index) ?? false;
        const isLiked = liked?.includes(index) ?? false;
        const rating = memberRatings?.findLast(({ side }) => side === index)?.verdict;
        const mark = rating && memberMarks[rating];
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            className={classes.thumb}
            data-duration={!!duration || undefined}
            data-thumb={index}
            data-picked={isPicked || undefined}
            aria-selected={index === side}
            aria-label={`${names[index]}${isPicked ? ", Picked" : ""}${isLiked ? ", Liked" : ""}${mark ? `, ${mark.label}` : ""}`}
            onClick={() => {
              if (scrub.current?.moved) return;
              if (index === side && togglePick) togglePick(index);
              else setSide(index);
            }}
          >
            <img src={mediaSource(item).thumbnailUrl} alt="" draggable={false} />
            <VideoDurationBadge duration={duration} compact />
            <span className={classes.thumbName} aria-hidden>
              {card.kind === "set" || card.kind === "pair" ? memberName(card, index) : ""}
            </span>
            {mark && (
              <span className={classes.thumbRating} data-rating={rating} aria-hidden>
                <mark.icon size={13} strokeWidth={2.5} />
              </span>
            )}
            {isPicked && (
              <span className={classes.thumbTick} aria-hidden>
                <Check size={11} strokeWidth={3.5} />
              </span>
            )}
            {isLiked && (
              <span className={classes.thumbLike} aria-hidden>
                <icons.like size={10} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Why the card is here: what kind of card it is, then what it explores or compares. */
function cardReason(card: DeckCard, item: MediaItem) {
  const dream = item.dream;
  // A gallery result says what it was asked for, unless its title already does.
  const prompt = item.prompt?.trim() ?? "";
  const detail = dream
    ? dream.why || dream.brief || dream.inputs?.choice || ""
    : prompt.toLowerCase() === mediaTitle(item).toLowerCase()
      ? ""
      : prompt;
  if (card.kind === "pair")
    return {
      headline: card.question,
      detail: dream?.why || card.labels?.map((_, index) => sideLabel(card, index)).join(", "),
    };
  if (card.kind === "set")
    return {
      headline: `Set of ${card.items.length} · ${card.title}`,
      detail: detail || dreamSource(dream?.arm),
    };
  if (!dream) return { headline: "From your gallery", detail };
  return {
    headline:
      [dreamSource(dream.arm), dream.inputs?.project].filter(Boolean).join(" · ") || "New idea",
    detail,
  };
}

/**
 * One Dream card with its title, caption and thumbnail strip clear of the fitted media.
 * Desktop shows a comparison or set side by side, where a click picks a side and a double click
 * shows it alone; phones and `solo` show one side at a time, picked on the media or the strip. A
 * single picture shown alone zooms as the viewer's does; a tap shows or hides the chrome.
 */
export function DreamCard({
  card,
  top,
  view = restingView,
  phone,
  names,
  label,
  original,
  showOriginal,
  swipe,
  playback,
  extras,
  rateEach,
  ratingMode,
  fullScreenActions,
  titleTarget,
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
  /** A recreated image's source, offered beside it. */
  original?: MediaItem;
  showOriginal?: { shown: boolean; set: (shown: boolean) => void };
  swipe?: ReturnType<typeof useCardSwipe>;
  playback?: ReturnType<typeof useDreamPlayback>;
  extras?: ReactNode;
  rateEach?: boolean;
  ratingMode?: ReactNode;
  fullScreenActions?: ReactNode;
  titleTarget?: HTMLElement | null;
  hint?: ReactNode;
  onDisplayed?: (item: MediaItem) => void;
  setSide: (side: number) => void;
  togglePick: (side: number) => void;
  /** Picks every side, or none once all are picked. */
  pickAll?: () => void;
  toggleLike?: (side: number) => void;
  setSolo: (side: number) => void;
  toggleBare: () => void;
  details: { opened: boolean; toggle: () => void };
}) {
  const multi = card.kind === "pair" || card.kind === "set";
  const shownOriginal = Boolean(original && showOriginal?.shown);
  const members = shownOriginal ? [original!] : cardMembers(card);
  const solo = phone || view.solo || members.length === 1;
  const side = multi ? Math.min(view.side, members.length - 1) : 0;
  const pickTimer = useRef(0);
  const memberLabel = (index: number) =>
    card.kind === "pair" ? sideLabel(card, index) : `${memberName(card, index)}`;
  const reason = cardReason(card, cardMembers(card)[side]);
  // Docked Details carries the title itself.
  const showInfo = !details.opened || phone;
  const pane = (member: MediaItem, index: number) => {
    const current = index === side;
    const visible = !solo || current;
    const zoomable = top && solo && current && member.type === "image";
    return (
      <section
        key={member.id}
        className={classes.pane}
        data-current={current || undefined}
        data-picked={view.picked.includes(index) || undefined}
        aria-label={multi ? memberLabel(index) : undefined}
        aria-hidden={visible ? undefined : true}
        inert={!visible}
        onClick={(event) => {
          if (!top || event.detail === 0) return;
          if (!solo) {
            // A click picks the side; a double click shows it alone instead.
            window.clearTimeout(pickTimer.current);
            if (event.detail === 1)
              pickTimer.current = window.setTimeout(() => togglePick(index), 250);
          } else if (!zoomable) toggleBare();
        }}
        onDoubleClick={() => {
          if (!top || solo) return;
          window.clearTimeout(pickTimer.current);
          setSolo(index);
        }}
      >
        {zoomable ? (
          <div className={classes.fit}>
            <Suspense fallback={<DeckMedia item={member} onDisplayed={onDisplayed} />}>
              <ZoomImage
                mediaId={member.id}
                src={mediaSource(member).displayUrl}
                original={mediaSource(member).url}
                alt={member.prompt || "Dream image"}
                placeholder={mediaSource(member).thumbnailUrl}
                width={mediaSource(member).width}
                height={mediaSource(member).height}
                onTap={toggleBare}
                hideControls={view.bare}
                onDisplayed={() => onDisplayed?.(member)}
              />
            </Suspense>
          </div>
        ) : (
          <DeckMedia
            item={member}
            hostVideo={top}
            onDisplayed={top && visible ? onDisplayed : undefined}
          />
        )}
        {(!current || !showInfo) && <VideoDurationBadge duration={videoDuration(member)} />}
        {multi && (
          <Badge className={classes.label} variant="default" size="lg" radius="sm">
            {memberLabel(index)}
          </Badge>
        )}
        {multi && top && !rateEach && (!solo || current) && (
          <UnstyledButton
            className={classes.pick}
            aria-label={`Pick ${memberLabel(index)}`}
            aria-pressed={view.picked.includes(index)}
            onClick={(event) => {
              event.stopPropagation();
              togglePick(index);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <span>
              <Check size={16} strokeWidth={3} />
            </span>
          </UnstyledButton>
        )}
        {multi && top && !rateEach && toggleLike && (!solo || current) && (
          <UnstyledButton
            className={classes.pick}
            data-like
            aria-label={`Like ${memberLabel(index)}`}
            aria-pressed={view.liked.includes(index)}
            onClick={(event) => {
              event.stopPropagation();
              toggleLike(index);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <span>
              <icons.like size={15} />
            </span>
          </UnstyledButton>
        )}
      </section>
    );
  };
  const thumbnails =
    multi && solo ? (
      <Thumbnails
        card={card}
        members={members}
        side={side}
        picked={rateEach ? undefined : view.picked}
        liked={rateEach ? undefined : view.liked}
        memberRatings={rateEach ? view.memberRatings : undefined}
        names={members.map((_, index) =>
          card.kind === "pair" ? `Side ${memberName(card, index)}` : memberName(card, index),
        )}
        setSide={setSide}
        togglePick={rateEach ? undefined : togglePick}
        label={card.kind === "pair" ? "Sides" : "Members"}
      />
    ) : original && showOriginal ? (
      <Thumbnails
        card={card}
        members={[original, cardMembers(card)[0]]}
        side={showOriginal.shown ? 0 : 1}
        names={["Original", "Current"]}
        setSide={(index) => showOriginal.set(index === 0)}
        label="Image Versions"
      />
    ) : undefined;
  const inToolbar = top && !view.bare ? titleTarget : null;
  const header = (showInfo || fullScreenActions) && (
    <div className={classes.info} role="group" aria-label="Result Header">
      {showInfo && (
        <ViewerInfo
          item={members[side]}
          variant={card.kind === "pair" ? card.labels?.[side] : undefined}
          durationBadge
        />
      )}
      {fullScreenActions}
    </div>
  );
  const caption = !view.bare && (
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
  );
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
      {inToolbar
        ? createPortal(
            <div className={classes.toolbarResult} data-no-swipe>
              {header}
              <div className={classes.toolbarCaption} role="group" aria-label="Result Caption">
                {caption}
                {extras}
              </div>
            </div>,
            inToolbar,
          )
        : header}
      <div className={classes.media}>
        <div className={classes.panes}>{members.map(pane)}</div>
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
      {((!view.bare && !inToolbar) ||
        thumbnails ||
        ratingMode ||
        (top && (playback?.controls || (!view.bare && hint) || pickAll))) && (
        <div
          className={classes.cap}
          data-toolbar={!!inToolbar || undefined}
          role="group"
          aria-label={inToolbar ? "Result Controls" : "Result Caption"}
        >
          {!view.bare && !inToolbar && caption}
          {top && !view.bare && hint}
          {top && pickAll && (
            <SelectAll
              className={classes.pickAll}
              data-no-swipe
              selected={
                view.picked.length === members.length || (view.picked.length > 0 && "mixed")
              }
              onClick={pickAll}
            />
          )}
          {top && playback?.controls}
          {top && !inToolbar && extras}
          {ratingMode}
          {thumbnails}
        </div>
      )}
    </div>
  );
}

/** Shortcuts on desktop, and the entry to Media Alone while the deck is visible. */
export function CardExtras({
  atTop,
  phone,
  rateEach,
  toggleBare,
  shortcuts,
  setShortcuts,
}: {
  atTop?: boolean;
  phone?: boolean;
  rateEach?: boolean;
  toggleBare?: () => void;
  shortcuts: boolean;
  setShortcuts: (opened: boolean) => void;
}) {
  return (
    <Group gap={2} wrap="nowrap" data-no-swipe>
      {!phone && (
        <ShortcutsPopover
          shortcuts={rateEach ? dreamMemberShortcuts : dreamShortcuts}
          opened={shortcuts}
          setOpened={setShortcuts}
          position={atTop || !toggleBare ? "bottom-end" : "top-end"}
        />
      )}
      {toggleBare && (
        <Tooltip label="Media Alone (C)">
          <ActionIcon variant="subtle" color="gray" aria-label="Media Alone" onClick={toggleBare}>
            <icons.preview size={18} />
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}
