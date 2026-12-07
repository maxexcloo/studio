import { ActionIcon, Button, Tooltip } from "@mantine/core";
import type { ReactNode, RefObject } from "react";
import type { StoreMedia } from "studio-web/types";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { itemAction } from "../gallery/itemActions";
import { itemDraft, useStageDraft } from "../generation/openComposer";
import type { ShownSide } from "./useComparisonSides";

import classes from "./ComparePage.module.css";

/**
 * The selected side's actions: Details, Open, Recreate in Composer on saved comparisons, any
 * verdicts, and Pick, which makes it the winner (Winner, pressed, clears it).
 */
export function CompareDock({
  side,
  won,
  phone,
  details,
  picking,
  recreate,
  verdicts,
  detailsButton,
  openButton,
  onDetails,
  onOpen,
  onPick,
}: {
  side: ShownSide | undefined;
  won: boolean;
  phone: boolean;
  details: boolean;
  picking: boolean;
  recreate: boolean;
  verdicts?: ReactNode;
  detailsButton: RefObject<HTMLButtonElement | null>;
  openButton: RefObject<HTMLButtonElement | null>;
  onDetails: () => void;
  onOpen: (item: StoreMedia) => void;
  /** Without it nothing can be picked, as when archived. */
  onPick?: () => void;
}) {
  const stage = useStageDraft();
  const item = side?.item && !side.item.deletedAt ? side.item : undefined;
  const recreateAction = itemAction("prompt-composer");
  const label = side?.label;
  const pickLabel = !label
    ? "Pick as Winner"
    : won
      ? `Clear Winner ${label}`
      : `Pick ${label} as Winner`;
  const trophy = <icons.winner size={iconSizes.md} fill={won ? "currentColor" : "none"} />;
  const compact = phone ? "xs" : undefined;
  return (
    <div className={classes.dock} role="group" aria-label="Variant Actions">
      <Tooltip label="Generation Details">
        <ActionIcon
          ref={detailsButton}
          variant={details ? "light" : "subtle"}
          color="gray"
          aria-label="Generation Details"
          aria-expanded={details && Boolean(item)}
          disabled={!item}
          onClick={onDetails}
        >
          <icons.details />
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Open">
        <Button
          ref={openButton}
          variant="subtle"
          color="gray"
          size="sm"
          px={compact}
          aria-label="Open"
          aria-description={label}
          disabled={!item}
          onClick={() => item && onOpen(item)}
        >
          {phone ? <icons.preview size={iconSizes.lg} /> : "Open"}
        </Button>
      </Tooltip>
      {recreate && (
        <Button
          variant="default"
          size="sm"
          px={compact}
          aria-description={label}
          disabled={!item}
          onClick={() => item && stage(itemDraft(item))}
        >
          {recreateAction.label}
        </Button>
      )}
      {verdicts}
      {onPick && (
        <Tooltip label={pickLabel}>
          <Button
            size="sm"
            px={compact}
            radius="xl"
            leftSection={phone ? undefined : trophy}
            variant={won ? "light" : "filled"}
            aria-label={pickLabel}
            aria-pressed={won}
            disabled={!item || picking}
            onClick={onPick}
          >
            {phone ? trophy : won ? "Winner" : "Pick"}
          </Button>
        </Tooltip>
      )}
    </div>
  );
}
