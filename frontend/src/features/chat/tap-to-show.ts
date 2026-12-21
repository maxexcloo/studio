import { createSignal } from "solid-js";

import { desktop } from "../../lib/viewport";

/** A message's actions show on hover on desktop and on phones once it is tapped, until tapped again. */
export function useTapToShow() {
  const [on, setOn] = createSignal(false);
  return {
    shows: () => desktop() || on(),
    toggle: (e: MouseEvent) => {
      const at = e.target as HTMLElement;
      // A menu the actions opened reaches the message through its portal, so only the message's own taps count.
      const own = (e.currentTarget as HTMLElement).contains(at);
      if (!desktop() && own && !at.closest("button,a,[role=button],textarea,summary,details"))
        setOn(!on());
    },
  };
}
