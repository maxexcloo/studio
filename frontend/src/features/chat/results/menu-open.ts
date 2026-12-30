import { createEffect, createMemo, createSignal } from "solid-js";

/**
 * Whether one of a row's menus is open, for what the row then keeps showing: the signal, and what
 * each menu's trigger passes its props through. `:has()` would say the same, but makes the browser
 * check the whole row again on every change inside it.
 */
export function menuOpen() {
  // Written as a trigger goes too.
  const [open, setOpen] = createSignal(0, { ownedWrite: true });
  const watch = <T extends object>(trigger: T): T => {
    createEffect(
      () => String((trigger as { "aria-expanded"?: unknown })["aria-expanded"]) === "true",
      (on) => {
        if (!on) return;
        setOpen((n) => n + 1);
        return () => void setOpen((n) => n - 1);
      },
    );
    return trigger;
  };
  const shows = createMemo(() => open() > 0);
  return [shows, watch] as const;
}
