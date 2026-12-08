import { type FloatingPosition, Menu, Text } from "@mantine/core";
import { ChevronLeft } from "lucide-react";
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";

import { iconSizes, menuWidth } from "../theme";
import { MenuRows, opened, useSideMenus } from "./ActionMenuParts";
import type { Action, ActionGroups } from "./actions";
import { useVisibleRect } from "./useKeyboard";

import classes from "./ActionBar.module.css";

/** The groups as Menu items. Render inside a Menu.Dropdown. */
export function ActionMenuItems({
  groups,
  leading,
}: {
  groups: ActionGroups;
  leading?: ReactNode;
}) {
  const preferSideMenus = useSideMenus() && groups.some((group) => group.some(({ menu }) => menu));
  const [scrolling, setScrolling] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const [path, setPath] = useState<string[]>([]);
  const focus = useRef<string | null>(null);
  const uid = useId();
  const sideMenus = preferSideMenus && !scrolling && !path.length;
  useLayoutEffect(() => {
    const rows = content.current;
    const dropdown = rows?.closest<HTMLElement>("[data-menu-dropdown]");
    if (!preferSideMenus || !rows || !dropdown) return;
    // Mantine's side popups are inside their parent dropdown and would be clipped by scrolling.
    const measure = () => {
      const { paddingTop, paddingBottom } = getComputedStyle(dropdown);
      const available = dropdown.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      if (available > 0) setScrolling(rows.offsetHeight > available + 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(dropdown);
    observer.observe(rows);
    measure();
    return () => observer.disconnect();
  }, [preferSideMenus, path.length]);
  const levels: Action[] = [];
  let items = groups;
  if (!sideMenus)
    for (const id of path) {
      const branch = items.flat().find((item) => item.id === id);
      if (!branch?.menu) break;
      levels.push(branch);
      items = branch.menu;
    }
  const level = levels.at(-1);
  const backId = `${uid}-back`;
  const goBack = () => {
    if (!level) return;
    if (document.activeElement?.closest("[data-menu-dropdown]"))
      focus.current = `${uid}-${level.id}`;
    setPath(path.slice(0, levels.length - 1));
  };
  const showPath = (branch: string[], keyboard = false) => {
    if (keyboard || document.activeElement?.closest("[data-menu-dropdown]")) focus.current = backId;
    setPath(branch);
  };
  useLayoutEffect(() => {
    if (!focus.current) return;
    const target =
      document.getElementById(focus.current) ??
      content.current?.querySelector<HTMLElement>(
        `[data-action-focus="${CSS.escape(focus.current)}"]`,
      );
    target?.focus();
    focus.current = null;
  }, [path]);
  const rows = (
    <MenuRows
      groups={items}
      uid={uid}
      onSelected={level ? goBack : undefined}
      onOversized={sideMenus ? showPath : undefined}
      drill={
        sideMenus
          ? undefined
          : (id, keyboard) => showPath([...path.slice(0, levels.length), id], keyboard)
      }
    />
  );
  if (!level)
    return (
      <div className={sideMenus ? classes.sideOptions : undefined} ref={content}>
        {leading}
        {rows}
      </div>
    );
  return (
    <div
      className={classes.menuPage}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" && (event.target as Element).matches("[data-menu-item]"))
          goBack();
      }}
    >
      <Menu.Item
        id={backId}
        aria-label="Back"
        leftSection={<ChevronLeft size={iconSizes.md} />}
        rightSection={
          <Text size="xs" c="dimmed" truncate className={classes.menuTitle}>
            {level.label}
          </Text>
        }
        closeMenuOnClick={false}
        onClick={goBack}
      >
        Back
      </Menu.Item>
      <Menu.Divider />
      <div role="group" aria-label={level.label} className={classes.menuOptions} key={level.id}>
        {opened(level)}
        {rows}
      </div>
    </div>
  );
}

/** Phone action menus follow the visible room as the keyboard or browser chrome moves. */
export function useActionMenuBounds(opened: boolean) {
  const sideMenus = useSideMenus();
  const visible = useVisibleRect(!sideMenus && opened);
  if (sideMenus) return {};
  const bounds = { padding: 12, rootBoundary: visible ?? ("viewport" as const) };
  return {
    middlewares: { flip: bounds, shift: { ...bounds, crossAxis: true }, size: bounds },
    preventPositionChangeWhenVisible: false,
  };
}

/** A control's options as a menu opening on the `position` side; the tooltip never lingers over it. */
export function OptionsMenu({
  action: given,
  latest,
  position,
  target,
}: {
  action: Action;
  /** The bar's latest actions by id, which a memoised control's menu reads as it opens. */
  latest?: RefObject<Map<string, Action>>;
  position: FloatingPosition;
  target: ReactNode;
}) {
  const action = latest?.current.get(given.id) ?? given;
  // Each opening starts at the top level.
  const [opening, setOpening] = useState(0);
  const [opened, setOpened] = useState(false);
  const bounds = useActionMenuBounds(opened);
  const dropdown = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Menu
      {...bounds}
      position={position}
      width={menuWidth}
      // An option that moves focus itself (a Custom… dialog) keeps it; otherwise it
      // returns to the control that opened the menu.
      returnFocus={false}
      onClose={() =>
        setTimeout(() => {
          if (!document.activeElement || document.activeElement === document.body)
            opener.current?.focus({ preventScroll: true });
        })
      }
      onChange={(open) => {
        setOpened(open);
        // The closing menu hands focus back at once rather than at the end of its transition, so
        // keys meanwhile reach the page rather than the fading menu, and a dialog an option opens
        // returns focus to the control. An option that turns its control busy disables it, so
        // focus may not stay there.
        const focused = document.activeElement;
        if (!open && focused instanceof HTMLElement && dropdown.current?.contains(focused)) {
          focused.blur();
          opener.current?.focus({ preventScroll: true });
        }
      }}
      onOpen={() => {
        opener.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        (latest?.current.get(given.id) ?? given).onOpen?.();
        setOpening((count) => count + 1);
      }}
    >
      {target}
      <Menu.Dropdown ref={dropdown}>
        <ActionMenuItems key={opening} groups={action.menu!} />
      </Menu.Dropdown>
    </Menu>
  );
}
