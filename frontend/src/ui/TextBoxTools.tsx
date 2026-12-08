import {
  ActionIcon,
  type FloatingPosition,
  Loader,
  Menu,
  Tooltip,
  getDefaultZIndex,
} from "@mantine/core";
import { type MouseEvent, type RefObject, useRef } from "react";

import { menuWidth } from "../theme";
import { ActionMenuItems, useActionMenuBounds } from "./ActionMenu";
import type { Action, ActionGroups } from "./actions";
import { icons } from "./icons";
import { keepFocus } from "./keepFocus";
import { PopupTooltip } from "./PopupTooltip";

import classes from "./TextBox.module.css";

/** What a box's tools button needs: its name, what a tool is doing and how it keeps focus. */
interface ToolButton {
  title: string;
  busy?: string;
  more: RefObject<HTMLButtonElement | null>;
  focusTool: (event: MouseEvent) => void;
}

/** A box's tools menu, behind its AI icon or ⋯. */
function ToolsMenu({
  tools,
  groups,
  ai,
  position,
  opened,
  onChange,
  title,
  busy,
  more,
  focusTool,
}: ToolButton & {
  tools: Action[];
  groups: ActionGroups;
  ai: boolean;
  position: FloatingPosition;
  opened: boolean;
  onChange: (opened: boolean) => void;
}) {
  const openedFrom = useRef<Element | null>(null);
  const bounds = useActionMenuBounds(opened);
  return (
    <Menu
      position={position}
      width={menuWidth}
      {...bounds}
      // Compact rows keep the list short on a phone.
      styles={{ item: { minHeight: 36 } }}
      // Above any dialog holding the box: a card's sits over the popovers it opens from.
      zIndex={getDefaultZIndex("max")}
      opened={opened}
      onChange={onChange}
      onOpen={() => {
        openedFrom.current = document.activeElement;
        tools.forEach((tool) => tool.onOpen?.());
      }}
      // An item that moves focus itself keeps it; otherwise it returns, to the text where the menu
      // opened from it.
      returnFocus={false}
      onClose={() =>
        setTimeout(() => {
          const active = document.activeElement;
          const from = openedFrom.current;
          if (
            !active ||
            active === document.body ||
            // The chosen item keeps focus while the menu fades out.
            active.closest("[data-menu-dropdown]") ||
            (ai && from?.tagName !== "TEXTAREA" && active === from)
          )
            (
              (from?.tagName === "TEXTAREA" && from.isConnected
                ? from
                : more.current) as HTMLElement | null
            )?.focus({ preventScroll: true });
        })
      }
    >
      <PopupTooltip label={busy || (ai ? "AI" : "Actions")}>
        <Menu.Target>
          <ActionIcon
            ref={more}
            onMouseDown={focusTool}
            variant="subtle"
            color="gray"
            aria-label={ai ? `AI for ${title}` : `Actions for ${title}`}
            aria-busy={Boolean(busy) || undefined}
            aria-description={busy}
          >
            {busy ? (
              <Loader size={16} />
            ) : ai ? (
              <icons.assistant size={18} />
            ) : (
              <icons.more size={18} />
            )}
          </ActionIcon>
        </Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown>{opened && <ActionMenuItems groups={groups} />}</Menu.Dropdown>
    </Menu>
  );
}

/**
 * A box's tools: an AI tool with a single option runs it at once; it becomes a menu while there is
 * more, such as a proposal's Undo. Options loaded as the menu opens (Suggestions) keep the menu.
 */
export function BoxMenu(props: Parameters<typeof ToolsMenu>[0]) {
  const { tools, groups, ai, busy, more, focusTool } = props;
  const options = groups.flat().filter((option) => !option.heading);
  const [only] = options;
  if (
    ai &&
    options.length === 1 &&
    only!.onClick &&
    !only!.menu &&
    !only!.choice &&
    !tools.some((tool) => tool.onOpen)
  )
    return <DirectTool action={only!} busy={busy} more={more} focusTool={focusTool} />;
  return options.length > 0 && <ToolsMenu {...props} />;
}

/** An AI tool's only option, run at once from its icon. */
function DirectTool({
  action,
  busy,
  more,
  focusTool,
}: Omit<ToolButton, "title"> & { action: Action }) {
  return (
    <Tooltip label={busy || action.label}>
      <ActionIcon
        ref={more}
        onMouseDown={focusTool}
        variant="subtle"
        color="gray"
        aria-label={action.label}
        aria-busy={Boolean(busy) || undefined}
        aria-description={busy}
        disabled={action.disabled}
        onClick={action.onClick}
      >
        {busy ? <Loader size={16} /> : <icons.assistant size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}

/** A desktop box's Reset or Undo beside its text, or a menuless box's busy tool spinning. */
export function InlineEdit({ action, busy }: { action?: Action; busy?: string }) {
  return (
    <Tooltip label={busy || action!.label}>
      <ActionIcon
        onMouseDown={keepFocus}
        variant="subtle"
        color="gray"
        aria-label={action?.label ?? busy}
        loading={Boolean(busy)}
        onClick={action?.onClick}
      >
        {action?.icon && <action.icon size={16} />}
      </ActionIcon>
    </Tooltip>
  );
}

/** A busy tool's status under a box whose tools don't spin. */
export function BusyLine({ busy }: { busy: string }) {
  return (
    <span className={classes.busy} role="status">
      <Loader size={12} />
      {busy}
    </span>
  );
}
