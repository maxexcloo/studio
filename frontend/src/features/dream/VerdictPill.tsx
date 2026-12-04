import { ActionIcon, type MantineColor, Menu, Popover, Text, Tooltip } from "@mantine/core";
import { Check, X } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";

import type { DreamPassReason } from "../../../../shared/dream";
import type { MediaItem } from "../../../../shared/media";
import { menuWidth } from "../../theme";
import { useActionMenuBounds } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { useHold } from "../../ui/useHold";
import type { DeckCard } from "./deck";
import { DreamAnimate, DreamReport, sideControl, sideIconSize } from "./DreamReviewActions";
import type { DeckVerdict } from "./verdicts";

import classes from "./DreamPage.module.css";

const passReasonLabels = {
  taste: "Not My Taste",
  similar: "Too Similar",
  glitch: "Glitch",
} satisfies Record<Exclude<DreamPassReason, "skip">, string>;
const passReasons = Object.keys(passReasonLabels) as (keyof typeof passReasonLabels)[];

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
}: {
  verdict: DeckVerdict;
  label: string;
  description: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  hold?: Partial<ReturnType<typeof useHold>>;
}) {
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
}: {
  cardKey: string;
  label: string;
  description: string;
  act: (verdict: DeckVerdict, reason?: DreamPassReason) => void;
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
  undo,
  canUndo,
  takesReason,
  assistant,
}: {
  card?: DeckCard;
  item?: MediaItem;
  names: Record<DeckVerdict, string>;
  descriptions: Record<DeckVerdict, string>;
  act: (verdict: DeckVerdict, reason?: DreamPassReason) => void;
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
        {item && <DreamReport key={`report:${item.id}`} item={item} />}
      </div>
      {card && (
        <div className={classes.answers}>
          {takesReason ? (
            <PassButton
              cardKey={card.key}
              label={names.pass}
              description={descriptions.pass}
              act={act}
            />
          ) : (
            <VerdictButton
              verdict="pass"
              label={names.pass}
              description={descriptions.pass}
              onClick={() => act("pass")}
            />
          )}
          <VerdictButton
            verdict="like"
            label={names.like}
            description={descriptions.like}
            onClick={() => act("like")}
          />
          <VerdictButton
            verdict="accept"
            label={names.accept}
            description={descriptions.accept}
            onClick={() => act("accept")}
          />
        </div>
      )}
      <div className={classes.supporting} data-side="trail">
        {item && <DreamAnimate key={`animate:${item.id}`} item={item} />}
        {assistant}
      </div>
    </div>
  );
}
