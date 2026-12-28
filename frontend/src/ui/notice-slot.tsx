import type { JSX } from "@solidjs/web";
import { CircleAlert, CircleCheck, X } from "lucide";
import { createEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";

import { desktop, hosted } from "../lib/viewport";
import { Button } from "./button";
import { ClampedText } from "./clamped-text";
import { Spinner } from "./empty";
import { Icon } from "./icon";
import { notice, toast, type Notice } from "./toast";

/** Mounted slots, oldest first; the last, the header on top, shows the notification. */
const [slots, setSlots] = createSignal<symbol[]>([]);

/** Dismisses the notification showing once its time is up, held while pointed at or the tab is hidden. */
function useExpiry(shown: () => Notice | undefined) {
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
  return { onPointerEnter: hold, onPointerLeave: run };
}

/** A notification's parts: its icon, its words, its action and Dismiss. */
const Parts = (props: { notice: Notice }) => (
  <>
    <Show when={props.notice.kind !== "message"}>
      <span
        class={[
          "shrink-0",
          { loading: "text-muted", error: "text-danger", success: "text-success" }[
            props.notice.kind as "loading" | "error" | "success"
          ],
        ]}
      >
        {props.notice.kind === "loading" ? (
          <Spinner />
        ) : (
          <Icon of={props.notice.kind === "error" ? CircleAlert : CircleCheck} />
        )}
      </span>
    </Show>
    <ClampedText text={props.notice.message} class="flex-1" />
    <Show when={props.notice.action}>
      {(a) => (
        <Button
          variant="secondary"
          size="sm"
          class="shrink-0"
          onClick={() => {
            a().onClick();
            toast.dismiss(props.notice.id);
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
      onClick={() => toast.dismiss(props.notice.id)}
    >
      <Icon of={X} />
    </Button>
  </>
);

type SlotProps = { children?: JSX.Element; class?: JSX.ClassValue };

/**
 * A phone header's title, which a notification replaces for a moment in a bordered
 * pill, its action and Dismiss beside it. The slot is also the live region that announces it. Desktop's headers keep their
 * titles: `Toaster` shows the notification there.
 */
export const NoticeSlot = hosted ? (props: SlotProps) => <>{props.children}</> : WebNoticeSlot;

function WebNoticeSlot(props: SlotProps) {
  const slot = Symbol();
  onSettled(() => {
    setSlots((s) => [...s, slot]);
    return () => setSlots((s) => s.filter((x) => x !== slot));
  });
  const shown = () => (!desktop() && slots().at(-1) === slot ? notice() : undefined);
  const expiry = useExpiry(shown);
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
                // Its own bordered surface, so it reads as a notification and not as the header's title.
                "flex min-w-0 items-center gap-2 nest-bar bg-overlay ps-3! pe-(--nest-inset)! text-sm shadow-overlay [--nest-inset:--spacing(0.5)] motion-safe:animate-[fade_var(--duration-fast)_var(--ease-out)]",
                props.class,
              ]
            : "sr-only"
        }
        {...expiry}
      >
        <Show when={shown()}>{(n) => <Parts notice={n()} />}</Show>
      </div>
    </>
  );
}

/** A snackbar's surface, as the toaster's notification and what stacks with it wear. */
export const SNACKBAR =
  "pointer-events-auto flex w-fit max-w-md items-center gap-2 nest-bar bg-overlay ps-3 text-sm shadow-overlay [--nest-inset:--spacing(1.5)] animate-rise";

/**
 * Desktop's notifications: a snackbar in the bottom right corner, clear of the composer and over
 * whatever is open, with its action and Dismiss. Mounted once; `children` stack above it, as a
 * prompt that stays. Kobalte leaves a top layer usable and unhidden beside an open dialog.
 */
export function Toaster(props: { children?: JSX.Element }) {
  const shown = () => (desktop() && !hosted ? notice() : undefined);
  const expiry = useExpiry(shown);
  // It keeps its words as it fades out.
  const last = createMemo<Notice | undefined>((was) => shown() ?? was);
  return (
    <div
      data-kb-top-layer
      class="pointer-events-none fixed right-4 bottom-(--dock-clear) z-(--layer-notice) flex flex-col items-end gap-2"
    >
      {props.children}
      <div
        role={shown() ? "status" : undefined}
        aria-live={shown()?.kind === "error" ? "assertive" : "polite"}
        class={[
          SNACKBAR,
          "transition-[opacity,translate,visibility]",
          { "invisible translate-y-1 opacity-0": !shown() },
        ]}
        {...expiry}
      >
        <Show when={last()}>{(n) => <Parts notice={n()} />}</Show>
      </div>
    </div>
  );
}
