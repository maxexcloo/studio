import type { JSX } from "@solidjs/web";
import { CircleAlert, CircleCheck, X } from "lucide";
import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";

import { Button } from "./button";
import { ClampedText } from "./clamped-text";
import { Spinner } from "./empty";
import { Icon } from "./icon";
import { notice, toast } from "./toast";

/** Mounted slots, oldest first; the last, the header on top, shows the notification. */
const [slots, setSlots] = createSignal<symbol[]>([]);

/**
 * A header's title, which a notification replaces for a moment (held while pointed at or the tab is hidden), its action
 * and Dismiss beside it. The slot is also the live region that announces it.
 */
export function NoticeSlot(props: { children?: JSX.Element; class?: JSX.ClassValue }) {
  const slot = Symbol();
  onSettled(() => {
    setSlots((s) => [...s, slot]);
    return () => setSlots((s) => s.filter((x) => x !== slot));
  });
  const shown = () => (slots().at(-1) === slot ? notice() : undefined);
  let timer = 0;
  const hold = () => clearTimeout(timer);
  const run = () => {
    hold();
    const n = shown();
    // A hidden tab holds it, so what arrived while away is still there to read.
    if (n && Number.isFinite(n.duration) && !document.hidden)
      timer = window.setTimeout(() => toast.dismiss(n.id), n.duration);
  };
  createEffect(shown, run);
  document.addEventListener("visibilitychange", run);
  onCleanup(() => {
    hold();
    document.removeEventListener("visibilitychange", run);
  });
  return (
    <>
      {/* Shown again, the title fades back in: its animation restarts as it leaves `display: none`. */}
      <div
        class={
          shown()
            ? "hidden"
            : "contents motion-safe:*:animate-[fade_var(--duration-fast)_var(--ease-out)]"
        }
      >
        {props.children}
      </div>
      <div
        role={shown() ? "status" : undefined}
        aria-live={shown()?.kind === "error" ? "assertive" : "polite"}
        class={
          shown()
            ? [
                "flex min-w-0 items-center gap-2 text-sm motion-safe:animate-[fade_var(--duration-fast)_var(--ease-out)]",
                props.class,
              ]
            : "sr-only"
        }
        onPointerEnter={hold}
        onPointerLeave={run}
      >
        <Show when={shown()}>
          {(n) => (
            <>
              <Show when={n().kind !== "message"}>
                <span class="shrink-0 text-muted">
                  {n().kind === "loading" ? (
                    <Spinner />
                  ) : (
                    <Icon of={n().kind === "error" ? CircleAlert : CircleCheck} />
                  )}
                </span>
              </Show>
              <ClampedText text={n().message} />
              <Show when={n().action}>
                {(a) => (
                  <Button
                    variant="secondary"
                    size="sm"
                    class="shrink-0"
                    onClick={() => {
                      a().onClick();
                      toast.dismiss(n().id);
                    }}
                  >
                    {a().label}
                  </Button>
                )}
              </Show>
              <Button
                variant="ghost"
                size="sm"
                label="Dismiss"
                class="shrink-0"
                onClick={() => toast.dismiss(n().id)}
              >
                <Icon of={X} />
              </Button>
            </>
          )}
        </Show>
      </div>
    </>
  );
}
