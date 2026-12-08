import { ActionIcon, type MantineColor, Menu, Popover, Stack, Text, Tooltip } from "@mantine/core";
import { Check } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { iconSizes, menuWidth } from "../../theme";
import { useActionMenuBounds } from "../../ui/ActionMenu";
import { ActionMenuItems } from "../../ui/ActionMenu";
import type { ActionGroups } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { useHold } from "../../ui/useHold";
import { useSideways, useTouch } from "../../ui/usePhone";
import { versionPendingReason } from "../gallery/versionPending";
import { type DislikeReason, dislikeReasonLabels, dislikeReasons } from "./cards";
import type { DeckCard } from "./deck";
import { DeckAnimate, sideControl, sideIconSize, useDeckIssues } from "./DeckActions";
import type { DeckVerdict } from "./verdicts";

import classes from "./VerdictPill.module.css";

type Look = { glyph: ReactNode; color?: MantineColor };
const looks: Record<DeckVerdict, Look> = {
  dislike: { glyph: <icons.dislike size={20} strokeWidth={2.5} />, color: "red" },
  // Like takes the primary colour, as a pressed Like does in the gallery.
  like: { glyph: <icons.like size={20} strokeWidth={2.5} /> },
  keep: { glyph: <Check size={22} strokeWidth={2.5} />, color: "green" },
};
/** Gallery Review's Skip, which leaves the item unrated. */
const skipLook: Look = {
  glyph: <icons.skip size={iconSizes.xl} strokeWidth={2.5} />,
  color: "gray",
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

/**
 * A round verdict named by its live name, which its tooltip shows with what it does. Touch screens,
 * which have no tooltips, show the name under it, except a phone held sideways, which keeps its
 * height for the media.
 */
export function VerdictButton({
  verdict,
  label,
  description,
  onClick,
  hold,
  look = looks[verdict],
  disabled = false,
}: {
  verdict: DeckVerdict;
  label: string;
  description: string;
  look?: Look;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  hold?: Partial<ReturnType<typeof useHold>>;
  /** A new version of the result is being made (`useVersionPending`). */
  disabled?: boolean;
}) {
  const named = useTouch() && !useSideways();
  if (disabled) description = versionPendingReason;
  const { consumeClick: _consume, ...handlers } = hold ?? {};
  const button = (
    <Tooltip label={disabled ? description : `${label}: ${description}`}>
      <ActionIcon
        className={classes.answer}
        data-touch-target
        variant={verdict === "keep" ? "filled" : "light"}
        color={look.color}
        radius="50%"
        aria-label={label}
        aria-description={description}
        aria-keyshortcuts={verdict === "dislike" && hold ? "Shift+F10" : undefined}
        disabled={disabled}
        {...handlers}
        onClick={onClick}
      >
        {look.glyph}
      </ActionIcon>
    </Tooltip>
  );
  return named ? (
    <Stack gap="3xs" align="center" className={classes.verdict}>
      {button}
      <Text component="span" size="xs" c="dimmed" className={classes.verdictLabel} aria-hidden>
        {label}
      </Text>
    </Stack>
  ) : (
    button
  );
}

/**
 * Dislike, whose hold, right-click or Shift+F10 opens its reasons at the press point: Dream's own
 * (`reasons`), then the issues the gallery's Dislike ▾ offers for the result shown.
 */
function DislikeButton({
  cardKey,
  label,
  description,
  act,
  reasons,
  issues,
  disabled,
}: {
  cardKey: string;
  label: string;
  description: string;
  act: (verdict: DeckVerdict, reason?: DislikeReason) => void;
  reasons: boolean;
  issues: ActionGroups;
  disabled: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const [press, setPress] = useState<{ key: string; x: number; y: number }>();
  const opened = press?.key === cardKey;
  const bounds = useActionMenuBounds(opened);
  const hold = useHold(cardKey, ({ x, y }) => {
    const rect = anchor.current!.getBoundingClientRect();
    setPress({ key: cardKey, x: x - rect.left, y: y - rect.top });
  });
  return (
    <Menu
      {...bounds}
      id={id}
      opened={opened}
      onChange={(next) => {
        if (!next) setPress(undefined);
      }}
      position="top-start"
      width={menuWidth}
      withinPortal
    >
      <div className={classes.dislikeAnchor} ref={anchor}>
        <VerdictButton
          verdict="dislike"
          label={label}
          description={description}
          hold={hold}
          disabled={disabled}
          onClick={(event) => {
            if (!hold.consumeClick(event)) act("dislike");
          }}
        />
        <Popover.Target popupType="menu">
          <span
            aria-hidden
            className={classes.dislikePoint}
            style={{ left: press?.x, top: press?.y }}
          />
        </Popover.Target>
      </div>
      <Menu.Dropdown aria-label="Dislike Reason" aria-labelledby="">
        {opened && (
          <ActionMenuItems
            groups={[
              reasons
                ? dislikeReasons.map((reason) => ({
                    id: reason,
                    label: dislikeReasonLabels[reason],
                    onClick: () => act("dislike", reason),
                  }))
                : [],
              ...issues,
            ]}
          />
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * The verdicts in one compact floating pill at the same place for every card: Undo, then Dislike,
 * Like and Accept or Skip, named by their live names, then Animate and AI, every control one
 * gap apart. Nothing folds into a menu; small screens shrink the controls instead.
 */
export function VerdictPill({
  card,
  item,
  names,
  descriptions,
  act,
  held = false,
  undo,
  canUndo,
  takesReason,
  assistant,
}: {
  card?: DeckCard;
  item?: StoreMedia;
  names: Record<DeckVerdict, string>;
  descriptions: Record<DeckVerdict, string>;
  act: (verdict: DeckVerdict, reason?: DislikeReason) => void;
  /** A new version of the result is being made, so the verdicts wait. */
  held?: boolean;
  undo: () => void;
  canUndo: boolean;
  /** Whether Dislike can carry one of Dream's reasons, held or from its menu. */
  takesReason: boolean;
  assistant?: ReactNode;
}) {
  const issues = useDeckIssues(item);
  return (
    <div
      role="group"
      aria-label={card?.kind === "library" ? "Rating Actions" : "Dream Actions"}
      className={classes.pill}
    >
      <div className={classes.supporting} data-side="lead">
        <DeckUndo disabled={!canUndo} onClick={undo} />
      </div>
      {card && (
        <div className={classes.answers}>
          <DislikeButton
            cardKey={card.key}
            label={names.dislike}
            description={descriptions.dislike}
            act={act}
            reasons={takesReason}
            issues={issues.groups}
            disabled={held}
          />
          <VerdictButton
            verdict="like"
            label={names.like}
            description={descriptions.like}
            disabled={held}
            onClick={() => act("like")}
          />
          <VerdictButton
            verdict="keep"
            label={names.keep}
            description={descriptions.keep}
            look={card.kind === "library" ? skipLook : undefined}
            disabled={held}
            onClick={() => act("keep")}
          />
        </div>
      )}
      <div className={classes.supporting} data-side="trail">
        {item && <DeckAnimate key={`animate:${item.id}`} item={item} />}
        {assistant}
      </div>
      {issues.dialogs}
    </div>
  );
}
