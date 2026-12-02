import { ActionIcon, type MantineColor, Menu, Popover, Text, Tooltip } from "@mantine/core";
import { Check, X } from "lucide-react";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";

import type { DreamPassReason } from "../../../../shared/dream";
import { likeColour, menuWidth } from "../../theme";
import type { MediaItem } from "../../types";
import { useActionMenuBounds } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { useHold } from "../../ui/useHold";
import { type Choice, dreamChoices } from "./choices";
import type { DeckCard } from "./deck";
import { DreamAnimate, DreamReport, sideControl, sideIconSize } from "./DreamReviewActions";

import classes from "./DreamPage.module.css";

const passReasonLabels = {
  taste: "Not My Taste",
  similar: "Too Similar",
  glitch: "Glitch",
} satisfies Record<Exclude<DreamPassReason, "skip">, string>;
const passReasons = Object.keys(passReasonLabels) as (keyof typeof passReasonLabels)[];

/** Each answer's round button: its glyph, or a comparison side's letter, and its tint. */
const looks: Record<string, { glyph: ReactNode; color: MantineColor }> = {
  discard: { glyph: <X size={30} strokeWidth={2.5} />, color: "red" },
  like: { glyph: <icons.likeVerdict size={28} strokeWidth={2.5} />, color: likeColour },
  keep: { glyph: <Check size={30} strokeWidth={2.5} />, color: "green" },
  neither: { glyph: <icons.passAll size={28} strokeWidth={2.5} />, color: "red" },
  both: { glyph: <icons.keepAll size={28} strokeWidth={2.5} />, color: "green" },
};

export function DeckUndo({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Tooltip label="Undo">
      <ActionIcon
        {...sideControl}
        data-touch-target
        aria-label="Undo"
        disabled={disabled}
        onClick={onClick}
      >
        <icons.undo size={sideIconSize} />
      </ActionIcon>
    </Tooltip>
  );
}

function PassButton({
  cardKey,
  choice,
  id,
  title,
  description,
  act,
}: {
  cardKey: string;
  choice: Choice["choice"];
  id: string;
  title: string;
  description: string;
  act: (choice: Choice["choice"], reason?: DreamPassReason) => void;
}) {
  const idBase = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const [press, setPress] = useState<{ key: string; x: number; y: number }>();
  const opened = press?.key === cardKey;
  const bounds = useActionMenuBounds(opened);
  const { consumeClick, ...hold } = useHold(cardKey, ({ x, y }) => {
    const rect = anchor.current!.getBoundingClientRect();
    setPress({ key: cardKey, x: x - rect.left, y: y - rect.top });
  });
  return (
    <Menu
      {...bounds}
      id={idBase}
      opened={opened}
      onChange={(next) => {
        if (!next) setPress(undefined);
      }}
      position="bottom-start"
      width={menuWidth}
      withinPortal
    >
      <span className={classes.passAnchor} ref={anchor}>
        <Tooltip label={description} disabled={opened}>
          <ActionIcon
            className={classes.answer}
            data-touch-target
            variant="light"
            color={looks[id].color}
            radius="50%"
            aria-label={title}
            aria-description={description}
            aria-keyshortcuts="Shift+F10"
            data-pass
            {...hold}
            onClick={(event) => {
              if (!consumeClick(event)) act(choice);
            }}
          >
            {looks[id].glyph}
          </ActionIcon>
        </Tooltip>
        <Popover.Target popupType="menu">
          <span
            aria-hidden
            className={classes.passPoint}
            style={{ left: press?.x, top: press?.y }}
          />
        </Popover.Target>
      </span>
      <Menu.Dropdown aria-label="Pass Reason" aria-labelledby="">
        <Menu.Label>Pass Reason</Menu.Label>
        {passReasons.map((reason) => (
          <Menu.Item key={reason} onClick={() => act(choice, reason)}>
            {passReasonLabels[reason]}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * The deck's verdicts, large and centred, with smaller supporting controls on either side: Undo and
 * Report before them, Animate and AI after. A fullscreen image comparison judges the image shown
 * here and leaves its whole-comparison answers to the selector's menu.
 */
export function DeckButtons({
  card,
  item,
  act,
  hidden,
  expanded,
  steady = false,
  singleImageComparison = false,
  marked = false,
  leading,
  trailing,
  quickRating = false,
}: {
  card: DeckCard;
  item: MediaItem;
  act: (choice: Choice["choice"], reason?: DreamPassReason) => void;
  hidden: boolean;
  expanded?: boolean;
  /**
   * Keeps one height for every kind of card, so a deck mixing comparisons and single cards keeps
   * its card's size from one to the next.
   */
  steady?: boolean;
  singleImageComparison?: boolean;
  marked?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  quickRating?: boolean;
}) {
  const comparison = card.kind === "pair" && !singleImageComparison && !marked;
  const answers = dreamChoices(card, singleImageComparison, quickRating, marked)
    .at(-1)!
    .filter(({ id }) => !(singleImageComparison && !marked && (id === "neither" || id === "both")));
  const rate = expanded ? "Rate This Image & Keep Set" : "Rate Cover & Keep Set";
  return (
    <div
      role="group"
      aria-label={
        comparison ? "Comparison Answers" : quickRating ? "Rating Actions" : "Dream Actions"
      }
      className={classes.buttons}
      aria-hidden={hidden}
      inert={hidden}
    >
      <div
        className={classes.buttonRow}
        data-answers={answers.length}
        data-steady={steady || undefined}
        data-comparison-size={comparison && card.kind === "pair" ? card.items.length : undefined}
      >
        <div className={classes.supporting} data-side="lead">
          {leading}
          {!hidden && <DreamReport key={`report:${item.id}`} item={item} />}
        </div>
        <div className={classes.answers}>
          {answers.map(({ choice, id, label: title, primary }) => {
            const side = id === "a" || id === "b" || id === "c";
            const pass =
              !quickRating && (id === "neither" || (id === "discard" && card.kind !== "set"));
            const description = pass
              ? "Hold to Add a Reason"
              : marked
                ? id === "like"
                  ? "Like Marked & Pass the Rest"
                  : "Keep Marked & Pass the Rest"
                : id === "like" && card.kind === "set"
                  ? rate
                  : !quickRating && id === "like"
                    ? "Keep, Like and Teach Dream"
                    : !quickRating && (id === "keep" || id === "both")
                      ? "Keep Unrated and Teach Dream"
                      : undefined;
            if (pass)
              return (
                <PassButton
                  key={id}
                  cardKey={card.key}
                  choice={choice}
                  id={id}
                  title={title}
                  description={description!}
                  act={act}
                />
              );
            return (
              <Fragment key={id}>
                <Tooltip label={description ?? title}>
                  <ActionIcon
                    className={classes.answer}
                    data-touch-target
                    variant={primary ? "filled" : "light"}
                    color={side ? "blue" : looks[id].color}
                    radius="50%"
                    data-size={
                      side && card.kind === "pair" && card.items.length === 2 ? "large" : undefined
                    }
                    aria-label={title}
                    aria-description={description}
                    onClick={() => act(choice)}
                  >
                    {side ? (
                      <Text fw={700} fz={26}>
                        {title}
                      </Text>
                    ) : (
                      looks[id].glyph
                    )}
                  </ActionIcon>
                </Tooltip>
              </Fragment>
            );
          })}
        </div>
        <div className={classes.supporting} data-side="trail">
          {!hidden && item.type === "image" && (
            <DreamAnimate key={`animate:${item.id}`} item={item} />
          )}
          {trailing}
        </div>
      </div>
    </div>
  );
}
