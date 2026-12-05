import { type RefObject, useState } from "react";
import { flushSync } from "react-dom";

import { type ActionGroups, findAction, usualAction } from "../../ui/ActionBar";
import { type Shortcut, ShortcutsPopover } from "../../ui/Shortcuts";
import { useSurfaceKeys } from "../../ui/useSurfaceKeys";
import { sideShortcuts, viewerShortcuts } from "./shortcuts";
import type { Picture } from "./ViewerPicture";

/** Keys that run one of the shown actions, as a click on it would, by action id. */
export type ViewerKeys = {
  groups: RefObject<ActionGroups>;
  /** Lowercase key, or "Delete", to the action it runs. */
  actions: Record<string, string>;
};

/** A surface's own actions answer E for their Edit and F for their Like. */
export const surfaceKeys = { e: "edit", f: "like" };

type Sides = {
  viewable: Picture[];
  currentIndex: number;
  together: boolean;
  showSide: (side: never) => void;
  showSides: (shown: boolean) => void;
};

/**
 * The viewer's keys: ← → step, ↑ shows Details, C shows the media alone, Escape steps back and
 * a comparison's 1–9 and Z pick and show its sides; the rest run the shown actions. Returns the
 * desktop Shortcuts popover that ? also opens.
 */
export function useViewerKeys({
  stage,
  keys,
  enabled,
  bare,
  phone,
  immersive,
  quiet,
  sides,
  navigate,
  showNavigation,
  move,
  dismiss,
  showDetails,
  cycle,
  standard,
}: {
  stage: RefObject<HTMLDivElement | null>;
  keys?: ViewerKeys;
  enabled: boolean;
  bare: boolean;
  phone: boolean;
  immersive: boolean;
  quiet: boolean;
  sides: Sides | null;
  navigate: (item: Picture) => void;
  showNavigation: boolean;
  move: (direction: -1 | 1) => void;
  dismiss: () => void;
  showDetails: () => void;
  cycle: () => void;
  standard: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const actionKeys = Object.keys(keys?.actions ?? {}).map((key) =>
    key === "Delete" ? key : key.toUpperCase(),
  );
  const shortcuts: Shortcut[] = [
    ...viewerShortcuts.filter(({ keys: [[key]] }) =>
      key === "C"
        ? quiet
        : key.length === 1 && /[A-Z]/.test(key)
          ? actionKeys.includes(key)
          : key !== "Delete" || actionKeys.includes(key),
    ),
    ...(sides ? sideShortcuts : []),
  ];
  /** A comparison's keys: ←/→ move between the sides, 1–9 pick one, Z shows one alone or all. */
  function sideKey(key: string) {
    if (!sides) return false;
    const { viewable, currentIndex, together } = sides;
    if (/^[1-9]$/.test(key) && Number(key) <= viewable.length) {
      const side = viewable[Number(key) - 1];
      if (side.id !== viewable[currentIndex].id) navigate(side);
      return true;
    }
    const buttons = together
      ? [...(stage.current?.querySelectorAll<HTMLElement>("[data-side]") ?? [])]
      : [];
    const focused = buttons.indexOf(document.activeElement as HTMLElement);
    if (key === "z") {
      if (together) sides.showSide(viewable[focused < 0 ? currentIndex : focused] as never);
      else sides.showSides(true);
      return true;
    }
    if (together && (key === "arrowleft" || key === "arrowright")) {
      const from = focused < 0 ? currentIndex : focused;
      const to = Math.max(0, Math.min(buttons.length - 1, from + (key === "arrowright" ? 1 : -1)));
      buttons[to]?.focus();
      return true;
    }
    return false;
  }
  function runAction(event: KeyboardEvent) {
    const id = keys?.actions[event.key === "Delete" ? "Delete" : event.key.toLowerCase()];
    const found = id && keys && findAction(keys.groups.current, id);
    if (!found) return false;
    event.preventDefault();
    // A control with options runs its first, as a click on it would.
    const action = usualAction(found);
    if (
      action?.onClick &&
      !found.disabled &&
      !action.disabled &&
      !action.loading &&
      !event.repeat
    ) {
      if (immersive) flushSync(standard);
      action.onClick();
    }
    return true;
  }
  const id = useSurfaceKeys(stage, {
    enabled,
    shortcuts: !phone && !bare && !immersive ? { opened, setOpened } : undefined,
    captureEscape: true,
    focus: stage,
    leaveText: () => stage.current?.focus({ preventScroll: true }),
    onEscape: (event) => {
      event.preventDefault();
      dismiss();
    },
    onKey: (event) => {
      if (event.shiftKey) return;
      if (sideKey(event.key.toLowerCase())) return event.preventDefault();
      if (!bare && runAction(event)) return;
      if (event.key === "ArrowUp") {
        event.preventDefault();
        showDetails();
      } else if (quiet && event.key.toLowerCase() === "c") {
        event.preventDefault();
        if (!event.repeat) cycle();
      } else if (showNavigation && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? -1 : 1);
      }
    },
  });
  return (
    !bare && (
      <ShortcutsPopover
        id={id}
        shortcuts={shortcuts}
        opened={opened}
        setOpened={setOpened}
        position="bottom-end"
        variant="default"
      />
    )
  );
}
