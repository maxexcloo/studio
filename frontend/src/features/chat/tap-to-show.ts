import { createSignal } from "solid-js";

import { desktop } from "../../lib/viewport";

/** A message's actions show on hover on desktop and on phones once it is tapped, until tapped again. */
export function useTapToShow() {
  const [on, setOn] = createSignal(false);
  return {
    shows: () => desktop() || on(),
    toggle: (e: MouseEvent) => {
      const at = e.target as HTMLElement;
      if (!desktop() && !at.closest("button,a,[role=button],textarea,summary")) setOn(!on());
    },
  };
}
