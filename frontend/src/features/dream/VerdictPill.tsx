import { ActionIcon, type MantineColor, Menu, Popover, Text, Tooltip } from "@mantine/core";
import { Check, X } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { menuWidth } from "../../theme";
import { useActionMenuBounds } from "../../ui/ActionMenu";
import { icons } from "../../ui/icons";
import { useHold } from "../../ui/useHold";
import { versionPendingReason } from "../gallery/versionPending";
import { type PassReason, passReasonLabels, passReasons } from "./cards";
import type { DeckCard } from "./deck";
import { DeckAnimate, DeckReport, sideControl, sideIconSize } from "./DeckActions";
import type { DeckVerdict } from "./verdicts";

import classes from "./VerdictPill.module.css";

const looks: Record<DeckVerdict, { glyph: ReactNode; color?: MantineColor }> = {
  pass: { glyph: <X size={28} strokeWidth={2.5} />, color: "red" },
  // Like takes the primary colour, as a pressed Like does in the gallery.
  like: { glyph: <icons.like size={26} strokeWidth={2.5} /> },
  accept: { glyph: <Check size={28} strokeWidth={2.5} />, color: "green" },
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

/** A round verdict with its live name under it. */
export function VerdictButton({
  verdict,
  label,
  description,
  onClick,
  hold,
  disabled = false,
}: {
  verdict: DeckVerdict;
  label: string;
  description: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  hold?: Partial<ReturnType<typeof useHold>>;
  /** A new version of the result is being made (`useVersionPending`). */
  disabled?: boolean;
}) {
  if (disabled) description = versionPendingReason;
  const { consumeClick: _consume, ...handlers } = hold ?? {};
  return (
    <div className={classes.verdict} data-verdict={verdict}>
      <Tooltip label={description}>
        <ActionIcon
          className={classes.answer}
          data-touch-target
          variant={verdict === "accept" ? "filled" : "light"}
          color={looks[verdict].color}
          radius="50%"
          aria-label={label}
          aria-description={description}
          aria-keyshortcuts={verdict === "pass" && hold ? "Shift+F10" : undefined}
          disabled={disabled}
          {...handlers}
          onClick={onClick}
        >
          {looks[verdict].glyph}
        </ActionIcon>
      </Tooltip>
      <Text component="span" className={classes.verdictLabel} aria-hidden>
        {label}
      </Text>
    </div>
  );
}

/** Pass, whose hold, right-click or Shift+F10 opens its reasons at the press point. */
function PassButton({
  cardKey,
  label,
  description,
  act,
  disabled,
}: {
  cardKey: string;
  label: string;
  description: string;
  act: (verdict: DeckVerdict, reason?: PassReason) => void;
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
      <div className={classes.passAnchor} ref={anchor}>
        <VerdictButton
          verdict="pass"
          label={label}
          description={description}
          hold={hold}
          disabled={disabled}
          onClick={(event) => {
            if (!hold.consumeClick(event)) act("pass");
          }}
        />
        <Popover.Target popupType="menu">
          <span
            aria-hidden
            className={classes.passPoint}
            style={{ left: press?.x, top: press?.y }}
          />
        </Popover.Target>
      </div>
      <Menu.Dropdown aria-label="Pass Reason" aria-labelledby="">
        <Menu.Label>Pass Reason</Menu.Label>
        {passReasons.map((reason) => (
          <Menu.Item key={reason} onClick={() => act("pass", reason)}>
            {passReasonLabels[reason]}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * The verdicts in one floating pill at the same place for every card: Undo and Report, then Pass,
 * Like and Accept with their live names, then Animate and AI, the four flanking controls one size.
 * Nothing folds into a menu; small screens shrink the controls instead.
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
  act: (verdict: DeckVerdict, reason?: PassReason) => void;
  /** A new version of the result is being made, so the verdicts wait. */
  held?: boolean;
  undo: () => void;
  canUndo: boolean;
  /** Whether Pass can carry a reason, held or from its menu. */
  takesReason: boolean;
  assistant?: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={card?.kind === "library" ? "Rating Actions" : "Dream Actions"}
      className={classes.pill}
    >
      <div className={classes.supporting} data-side="lead">
        <DeckUndo disabled={!canUndo} onClick={undo} />
        {item && <DeckReport key={`report:${item.id}`} item={item} />}
      </div>
      {card && (
        <div className={classes.answers}>
          {takesReason ? (
            <PassButton
              cardKey={card.key}
              label={names.pass}
              description={descriptions.pass}
              act={act}
              disabled={held}
            />
          ) : (
            <VerdictButton
              verdict="pass"
              label={names.pass}
              description={descriptions.pass}
              disabled={held}
              onClick={() => act("pass")}
            />
          )}
          <VerdictButton
            verdict="like"
            label={names.like}
            description={descriptions.like}
            disabled={held}
            onClick={() => act("like")}
          />
          <VerdictButton
            verdict="accept"
            label={names.accept}
            description={descriptions.accept}
            disabled={held}
            onClick={() => act("accept")}
          />
        </div>
      )}
      <div className={classes.supporting} data-side="trail">
        {item && <DeckAnimate key={`animate:${item.id}`} item={item} />}
        {assistant}
      </div>
    </div>
  );
}
