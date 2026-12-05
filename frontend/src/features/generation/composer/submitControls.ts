import type { KeyboardEvent, MouseEvent } from "react";

/** Keeps a blocked Generate focusable so its tooltip and description still explain why. */
export function blockedProps(reason: string | undefined) {
  return {
    "aria-description": reason,
    "aria-disabled": reason ? true : undefined,
    "data-disabled": reason ? true : undefined,
    onClick: (event: MouseEvent) => {
      if (reason) event.preventDefault();
    },
  };
}

/** Cmd/Ctrl+Enter submits unless blocked, without triggering native validation bubbles. */
export function submitShortcut(event: KeyboardEvent<HTMLFormElement>, blocked: boolean) {
  if (
    event.defaultPrevented ||
    !event.currentTarget.contains(event.target as Node) ||
    event.key !== "Enter" ||
    !(event.metaKey || event.ctrlKey) ||
    event.nativeEvent.isComposing
  )
    return;
  event.preventDefault();
  if (!blocked) event.currentTarget.requestSubmit();
}
