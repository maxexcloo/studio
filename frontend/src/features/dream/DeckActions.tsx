import { ActionIcon, Menu } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import type { StoreMedia } from "studio-web/types";

import { OptionsMenu } from "../../ui/ActionMenu";
import type { Action, ActionGroups } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { useAnimateAction } from "../gallery/animateMenu";
import { useItemContext } from "../gallery/MediaActionsContext";
import { useItemDialogs } from "../gallery/MediaActionsDialogs";
import { useEditAction } from "../gallery/MediaActionsEdit";
import { useDislikeIssues } from "../gallery/MediaActionsMore";
import { useRecreateAction } from "../gallery/MediaActionsRecreate";

import classes from "./VerdictPill.module.css";

export const sideControl = { variant: "subtle", color: "gray", size: "lg", radius: "xl" } as const;
export const sideIconSize = 20;

/** A flanking control whose options open above it. */
function DeckActionMenu({ action }: { action: Action }) {
  const { label, icon: Icon, disabled, loading } = action;
  return (
    <OptionsMenu
      action={action}
      position="top"
      target={
        <PopupTooltip label={label}>
          <Menu.Target>
            <ActionIcon
              {...sideControl}
              className={classes.menuControl}
              data-touch-target
              aria-label={label}
              disabled={disabled}
              loading={loading}
            >
              {Icon && <Icon size={sideIconSize} />}
              <ChevronDown size={10} className={classes.menuMark} aria-hidden />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
      }
    />
  );
}

/** Dislike's issues for the result shown, as the gallery's Dislike ▾ offers them, with their dialog. */
export function useDeckIssues(item: StoreMedia | undefined) {
  const context = useItemContext({ dialogs: useItemDialogs(item) });
  const issues = useDislikeIssues(item, context);
  return { groups: item ? issues.groups : [], dialogs: context.dialogs.dialogs };
}

/** Animate stays on this result, so the deck's verdicts, Undo and order are kept. */
export function DeckAnimate({ item }: { item: StoreMedia }) {
  const context = useItemContext({ dialogs: useItemDialogs(item) });
  const animate = useAnimateAction(item, context);
  return (
    animate && (
      <>
        <DeckActionMenu action={animate} />
        {context.dialogs.dialogs}
      </>
    )
  );
}

/**
 * The AI control: the result's Edit and Recreate as the gallery offers them, then what Dream
 * itself can do with the card (`dream`), such as More Like This and Ask. Taking the result to the
 * composer runs `onLeave`.
 */
export function DeckAssistant({
  item,
  dream,
  onLeave,
}: {
  item: StoreMedia;
  dream: Action[];
  onLeave?: () => void;
}) {
  const context = useItemContext({ dialogs: useItemDialogs(item), onLeave });
  const edit = useEditAction(item, context);
  const recreate = useRecreateAction(item, context);
  const menu: ActionGroups = [[edit, recreate], dream];
  return (
    <>
      <DeckActionMenu action={{ id: "assistant", label: "AI", icon: icons.assistant, menu }} />
      {context.dialogs.dialogs}
    </>
  );
}
