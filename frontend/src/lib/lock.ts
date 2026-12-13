import { ios } from "./viewport";

const edge = 20;

/**
 * Keeps the browser's own page gestures out of the app. iOS ignores `user-scalable=no`, so its pinch
 * (`gesture*`) is cancelled, and a touch starting within 20px of a side edge is cancelled to stop the
 * history swipe, except in fields. Android's back gesture can't be blocked; it pops history like Back.
 */
export function lockPageGestures() {
  if (!ios) return;
  for (const type of ["gesturestart", "gesturechange"]) {
    document.addEventListener(type, (e) => e.preventDefault());
  }
  document.addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      if (
        (t.clientX < edge || t.clientX > innerWidth - edge) &&
        !(e.target as Element).closest("input, textarea, [contenteditable]")
      )
        e.preventDefault();
    },
    { passive: false },
  );
}
