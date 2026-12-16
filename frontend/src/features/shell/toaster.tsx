import { useLocation } from "@solidjs/router";
import { CircleAlert, CircleCheck } from "lucide";
import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import { drag, flung } from "../../lib/drag";
import { animate, SLIDE } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { notices, toast, type Notice } from "../../ui/toast";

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

/** How many show at once; older ones wait beneath until those above go. */
const SHOWN = 3;

/** One banner: it goes once its time is up (held while pointed at or touched), or swiped aside. */
function Banner(props: { notice: Notice }) {
  let el!: HTMLDivElement;
  const go = (x = 0) =>
    void animate(
      el,
      { opacity: [1, 0], transform: [`translateX(${x}px)`, `translateX(${x * 2}px)`] },
      SLIDE,
    ).finished.then(
      () => toast.dismiss(props.notice.id),
      () => {},
    );
  let timer = 0;
  const hold = () => clearTimeout(timer);
  const run = () => {
    hold();
    if (Number.isFinite(props.notice.duration))
      timer = window.setTimeout(go, props.notice.duration);
  };
  createEffect(
    () => props.notice,
    () => run(),
  );
  onCleanup(hold);
  onSettled(() =>
    drag(el, {
      move: (d) => (el.style.transform = `translateX(${d.x}px)`),
      end: (d) => (flung(d.x, d.vx, el.offsetWidth / 3) ? go(d.x) : (el.style.transform = "")),
      cancel: () => (el.style.transform = ""),
    }),
  );
  return (
    <div
      ref={el}
      role={props.notice.kind === "error" ? "alert" : "status"}
      class="toast"
      onPointerEnter={hold}
      onPointerLeave={run}
    >
      <Show when={props.notice.kind !== "message"}>
        <span class="shrink-0 text-muted">
          {props.notice.kind === "loading" ? (
            <Spinner />
          ) : (
            <Icon of={props.notice.kind === "error" ? CircleAlert : CircleCheck} />
          )}
        </span>
      </Show>
      <span class="min-w-0 flex-1">{props.notice.message}</span>
      <Show when={props.notice.action}>
        {(a) => (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              a().onClick();
              toast.dismiss(props.notice.id);
            }}
          >
            {a().label}
          </Button>
        )}
      </Show>
    </div>
  );
}

/**
 * Notification banners, centred at the bottom of the screen just above whatever is docked there.
 * Mounted outside the shell's stacking context, so they show over the viewer too.
 */
export function Notifications() {
  const location = useLocation();
  const [bottom, setBottom] = createSignal(clearance());
  createEffect(
    () => [notices().length, location.pathname] as const,
    ([count]) => {
      // Measuring the docked bars forces a layout, so it waits for a notice to place.
      if (count) requestAnimationFrame(() => setBottom(clearance()));
    },
  );
  return (
    <section aria-label="Notifications" class="toaster" style={{ bottom: bottom() }}>
      <For each={notices().slice(-SHOWN)} keyed={(n) => n.id}>
        {(n) => <Banner notice={n()} />}
      </For>
    </section>
  );
}
