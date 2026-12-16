import { createSignal } from "solid-js";

import { desktop } from "../../lib/viewport";

/**
 * On phones only the last exchange shows its actions; tapping an earlier message shows its own.
 */
export function useTapToShow() {
  const [on, setOn] = createSignal(false);
  return {
    shows: (last: boolean) => desktop() || last || on(),
    toggle: (e: MouseEvent) => {
      const at = e.target as HTMLElement;
      if (!desktop() && !at.closest("button,a,[role=button],textarea,summary")) setOn(true);
    },
  };
}
