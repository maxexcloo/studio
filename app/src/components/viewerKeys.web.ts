// The viewer's keys on the web, as legacy had them: F likes, D dislikes, E edits with the prompt,
// P focuses the prompt, R makes more like this, Delete or Backspace deletes, and + − 0 zoom in, out
// and back to fit. Keys typed into a field or a menu, and any with a modifier (such as reload),
// are left alone.
import { useEffect, useEffectEvent } from "react";

import type { Action, ZoomLevel } from "@/ui/types";

type Keys = {
  actions: Action[];
  iterate: Action[];
  onPrompt: () => void;
  onZoom: (level: ZoomLevel) => void;
};

const ZOOM_KEYS: Record<string, ZoomLevel> = { "+": "in", "-": "out", "0": "fit", "=": "in" };

/** A choosable action by its key, looking inside menus such as Discover › More Like This. */
function find(actions: Action[], key: string): Action | undefined {
  for (const action of actions) {
    if (action.key === key && !action.menu) return action;
    const inner = action.menu && find(action.menu, key);
    if (inner) return inner;
  }
  return undefined;
}

export function useViewerKeys({ actions, iterate, onPrompt, onZoom }: Keys) {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest("input,textarea,[role=menu]"))
      return;
    const key = event.key.toLowerCase();
    const action =
      key === "f"
        ? find(actions, "like")
        : key === "d"
          ? find(actions, "dislike")
          : key === "e"
            ? (find(iterate, "edit") ?? find(iterate, "prompt"))
            : key === "r"
              ? find(iterate, "more")
              : key === "delete" || key === "backspace"
                ? find(actions, "delete")
                : undefined;
    const zoom = ZOOM_KEYS[key];
    if (zoom) {
      event.preventDefault();
      onZoom(zoom);
    } else if (key === "p") {
      event.preventDefault();
      onPrompt();
    } else if (action && !action.disabled) {
      event.preventDefault();
      action.onPress();
    }
  });
  useEffect(() => {
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
}
