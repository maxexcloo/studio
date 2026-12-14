import { useLocation } from "@solidjs/router";
import { createEffect, createSignal } from "solid-js";
import { Toaster, useSonner } from "solid-sonner";

import { dark } from "../../theme/presets";

/** How close to the bottom edge a bar must end to count as docked there. */
const DOCKED = 48;

/**
 * The distance from the bottom of the screen to the top of the forms and toolbars docked along it,
 * counting what docks with them, such as the viewer's thumbnail strip above its bar.
 */
function clearance() {
  const vv = visualViewport!;
  const floor = vv.offsetTop + vv.height;
  const docked = (r: DOMRect) =>
    r.height > 0 && r.right > 0 && r.left < innerWidth && Math.abs(floor - r.bottom) <= DOCKED;
  let top = floor;
  for (const bar of document.querySelectorAll("form, [role=toolbar]")) {
    let r = bar.getBoundingClientRect();
    if (!docked(r)) continue;
    for (let p = bar.parentElement; p; p = p.parentElement) {
      const pr = p.getBoundingClientRect();
      if (!docked(pr) || pr.height > vv.height / 2) break;
      r = pr;
    }
    top = Math.min(top, r.top);
  }
  return top < floor
    ? `${innerHeight - top + 8}px`
    : `calc(${innerHeight - floor}px + env(safe-area-inset-bottom) + 0.5rem)`;
}

/**
 * Notification banners, centred at the bottom of the screen just above whatever is docked there.
 * Mounted outside the shell's stacking context, so they show over the viewer too.
 */
export function Notifications() {
  const location = useLocation();
  const sonner = useSonner();
  const [bottom, setBottom] = createSignal(clearance());
  createEffect(
    () => [sonner.toasts().length, location.pathname] as const,
    () => {
      requestAnimationFrame(() => setBottom(clearance()));
    },
  );
  return (
    <Toaster
      theme={dark() ? "dark" : "light"}
      position="bottom-center"
      swipeDirections={["bottom", "left", "right"]}
      offset={{ bottom: bottom() }}
      mobileOffset={{ bottom: bottom(), left: "var(--page-inset)", right: "var(--page-inset)" }}
      style={{ "--width": "36rem" }}
      toastOptions={{ class: "studio-toast" }}
    />
  );
}
