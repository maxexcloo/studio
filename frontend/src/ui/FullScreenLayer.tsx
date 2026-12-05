import { useMergedRef } from "@mantine/hooks";
import { type ComponentPropsWithRef, type RefObject, useLayoutEffect, useRef } from "react";

import classes from "../theme/surfaces.module.css";

const screens = new Set<HTMLElement>();
const blocked = new Set<HTMLElement>();

function syncBackground() {
  const screen = [...screens].reduce<HTMLElement | undefined>(
    (top, node) =>
      !top || top.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING ? node : top,
    undefined,
  );
  const behind = new Set<HTMLElement>();
  // Keep a dialog's backdrop, and any popups or dialogs portalled above it, interactive.
  let branch = screen?.closest<HTMLElement>(".mantine-Modal-root, .mantine-Drawer-root") ?? screen;
  while (branch?.parentElement) {
    const parent: HTMLElement = branch.parentElement;
    const layers = parent === document.body || parent.hasAttribute("data-portal");
    for (const sibling of parent.children) {
      if (
        sibling instanceof HTMLElement &&
        sibling !== branch &&
        !sibling.matches(".mantine-Notifications-root") &&
        (!layers || branch.compareDocumentPosition(sibling) & Node.DOCUMENT_POSITION_PRECEDING)
      )
        behind.add(sibling);
    }
    if (parent === document.body) break;
    branch = parent;
  }
  for (const node of blocked) {
    if (behind.has(node)) continue;
    node.inert = false;
    blocked.delete(node);
  }
  for (const node of behind) {
    if (node.inert) continue;
    node.inert = true;
    blocked.add(node);
  }
}

export function useFullScreenLayer(
  surface: RefObject<HTMLElement | null>,
  opened: boolean,
  returnFocus = false,
) {
  useLayoutEffect(() => {
    const screen = surface.current;
    if (!opened || !screen) return;
    const opener = returnFocus ? document.activeElement : null;
    screens.add(screen);
    syncBackground();
    return () => {
      const focused = document.activeElement;
      screens.delete(screen);
      syncBackground();
      // Making the opener inert can blur it before Mantine records its own return target.
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        !opener.closest("[inert]") &&
        (focused === document.body || screen.contains(focused))
      )
        opener.focus({ preventScroll: true });
    };
  }, [surface, opened, returnFocus]);
}

/** Mantine retains the original section, transition and focus trap. */
export function FullScreenContent({
  ref,
  ...props
}: ComponentPropsWithRef<"section"> & { "data-full-screen"?: boolean; "data-hidden"?: boolean }) {
  const surface = useRef<HTMLElement>(null);
  const names = props.className?.split(" ");
  const full = props["data-full-screen"] || names?.includes(classes.fullScreen);
  useFullScreenLayer(
    surface,
    Boolean(full && !props["data-hidden"] && !names?.includes(classes.closedLayer)),
    (props.style as { "--studio-return-layer-focus"?: number } | undefined)?.[
      "--studio-return-layer-focus"
    ] === 1,
  );
  return <section {...props} ref={useMergedRef(ref, surface)} />;
}
