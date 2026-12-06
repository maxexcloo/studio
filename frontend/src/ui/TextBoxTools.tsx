import {
  ActionIcon,
  Button,
  type FloatingPosition,
  Loader,
  Menu,
  Tooltip,
  getDefaultZIndex,
} from "@mantine/core";
import { type MouseEvent, type ReactNode, type RefObject, useRef } from "react";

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

/** A box's tools menu, behind its AI icon, ⋯, or on phones More. */
function ToolsMenu({
  tools,
  groups,
  ai,
  phone,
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
  phone: boolean;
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
      // Compact rows, as on desktop, keep the list short on a phone.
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
          {phone && !ai ? (
            <Button
              ref={more}
              onMouseDown={focusTool}
              variant="subtle"
              color="gray"
              size="compact-xs"
              aria-label={`Actions for ${title}`}
              aria-busy={Boolean(busy) || undefined}
              aria-description={busy}
              leftSection={busy ? <Loader size={16} /> : undefined}
            >
              More
            </Button>
          ) : (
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
          )}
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
  return tools.length > 0 && <ToolsMenu {...props} />;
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

/** Copy, Clear, Reset or Undo beside the text, named. */
export function EditButton({ action }: { action: Action }) {
  return (
    <Button
      onMouseDown={keepFocus}
      variant="subtle"
      color="gray"
      size="compact-xs"
      disabled={action.disabled}
      onClick={action.onClick}
      className={classes.editAction}
      aria-label={action.label}
    >
      {action.icon && <action.icon size={16} className={classes.editIcon} />}
      <span className={classes.editText}>{action.label}</span>
    </Button>
  );
}

/** Copy, Clear, Reset or Undo in a tools bar, as an icon. */
export function BarEdit({ action }: { action: Action }) {
  return (
    <Tooltip label={action.label}>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={action.label}
        data-edit={action.id}
        disabled={action.disabled}
        onClick={action.onClick}
      >
        {action.icon && <action.icon size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}

/**
 * At rest an in-place box's tools stand over the text's end; while it has focus, the bar leads with
 * the menu and Copy, and Clear/Reset/Undo sits at its far end beside the form's primary, all as
 * icons of one size.
 */
export function ToolGroup({
  inBar,
  title,
  menu,
  edits,
  send,
}: {
  inBar: boolean;
  title: string;
  menu: ReactNode;
  edits: Action[];
  send: ReactNode;
}) {
  return (
    <div
      className={inBar ? classes.barTools : classes.corner}
      role="group"
      aria-label={`${title} Tools`}
      data-text-tools
      onMouseDown={keepFocus}
    >
      {inBar ? (
        <>
          {menu}
          {edits.map((action) => (
            <BarEdit key={action.id} action={action} />
          ))}
        </>
      ) : (
        <>
          {edits.map((action) => (
            <EditButton key={action.id} action={action} />
          ))}
          {menu}
        </>
      )}
      {send}
    </div>
  );
}
