import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { createEffect, createSignal, Show, untrack } from "solid-js";

import { desktop } from "../lib/viewport";
import { reducedMotion } from "../theme/motion";
import { Button } from "./button";
import { Icon } from "./icon";
import { NoticeSlot } from "./notice-slot";
import { backdropped, closeFocus, openFocus, topOnly, useOverlay } from "./overlay";

const CONTROL =
  "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

const widths = {
  sm: "w-[min(26rem,calc(100vw-2rem))]",
  md: "w-[min(28rem,calc(100vw-2rem))]",
  lg: "w-[min(30rem,calc(100vw-2rem))]",
  xl: "w-[min(40rem,calc(100vw-2rem))]",
  "2xl": "w-[min(60rem,calc(100vw-2rem))]",
};

/** Spread over the screen, centring the dialog. */
const BACKDROP =
  "fixed inset-x-0 top-(--vvtop) flex h-(--visual-viewport-height) w-full items-center justify-center";

/**
 * A centred dialog on Kobalte's, scrolling inside. Keeps mounted while playing its CSS exit
 * transition (with `inert` set immediately on close), then unmounts cleanly.
 */
export function Modal(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  size?: keyof typeof widths;
  /** Without the close button, for a question that must be answered. */
  required?: boolean;
  /** No title row: the title names it for assistive tech alone. */
  untitled?: boolean;
  /** Over popovers and what opens from them, as a question asked from any layer must be. */
  top?: boolean;
  /** Its route opens and closes it, so Back already does. */
  routed?: boolean;
  /** Opens again when history returns to the page a link inside it left. */
  reopens?: boolean;
  /** Its content changes at a press, as a wizard's steps: its top edge stays where its tallest would sit. */
  steps?: boolean;
  class?: string;
  /** Controls beside the close button. */
  actions?: JSX.Element;
  /** A row pinned under the scrolling body. */
  footer?: JSX.Element;
  children: JSX.Element;
}) {
  let overlay: HTMLElement | undefined,
    frame: HTMLDivElement | undefined,
    body: HTMLDivElement | undefined,
    above: HTMLDivElement | undefined,
    panel: HTMLDivElement | undefined;
  const layer = () => (props.top ? "z-(--layer-submenu)" : "z-(--z-index-overlay)");
  const [present, setPresent] = createSignal(untrack(() => props.open));
  const [exiting, setExiting] = createSignal(false);
  // Centred until a field in it is pressed or typed in. From then its top edge stays where it was as
  // the keyboard opens or a field grows, moving up only when the dialog would no longer fit.
  const [top, setTop] = createSignal<number>();
  const holdTop = (e: Event) => {
    if (top() === undefined && (e.target as Element).matches("input, textarea"))
      setTop(panel!.getBoundingClientRect().top - above!.getBoundingClientRect().top);
  };
  const backdrop = useOverlay(
    () => props.open && !props.routed,
    () => props.onOpenChange(false),
    {
      layer: true,
      reopen: untrack(() => props.reopens) ? () => props.onOpenChange(true) : undefined,
    },
  );
  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        if (!present()) setTop(undefined);
        setExiting(false);
        setPresent(true);
        return;
      }
      if (!present()) return;
      if (reducedMotion.matches) {
        setPresent(false);
        return;
      }
      setExiting(true);
      queueMicrotask(() => {
        const running = [overlay, frame?.firstElementChild as HTMLElement | null].flatMap(
          (el) => el?.getAnimations().map((a) => a.finished) ?? [],
        );
        void Promise.allSettled(running).then(() => {
          if (!props.open) {
            setPresent(false);
            setExiting(false);
          }
        });
      });
    },
  );
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} forceMount>
      <Show when={present()}>
        <Dialog.Portal>
          <Dialog.Overlay
            ref={[(el: HTMLElement) => (overlay = el), backdrop]}
            inert={exiting()}
            data-entering={exiting() ? undefined : "true"}
            data-exiting={exiting() ? "true" : undefined}
            class={[
              BACKDROP,
              layer(),
              "cursor-pointer bg-backdrop data-exiting:pointer-events-none motion-safe:data-entering:animate-[fade_var(--duration-open)_var(--ease-out)] motion-safe:data-exiting:animate-[fade-out_var(--duration-fast)_var(--ease-out)_forwards]",
            ]}
          />
          <div ref={frame} inert={exiting()} class={[BACKDROP, layer(), "pointer-events-none"]}>
            <div
              class="pointer-events-none flex h-(--visual-viewport-height) w-full min-w-0 flex-1 flex-col items-center p-4 motion-safe:data-entering:animate-[overlay-enter_var(--duration-open)_var(--ease-out)] motion-safe:data-exiting:animate-[overlay-exit_var(--duration-fast)_var(--ease-out)_forwards] md:w-fit md:p-10"
              data-entering={exiting() ? undefined : "true"}
              data-exiting={exiting() ? "true" : undefined}
              onBeforeInput={holdTop}
              onClick={holdTop}
            >
              {/* Gives way before the dialog does. */}
              <div
                ref={above}
                class="min-h-0 shrink-[9999]"
                style={{
                  height:
                    top() === undefined
                      ? props.steps
                        ? "max(0px, (100% - 54rem) / 2)"
                        : "0px"
                      : `${top()}px`,
                }}
              />
              <Dialog.Content
                ref={panel}
                class={[
                  "boxed pointer-events-auto relative flex max-h-full min-h-0 flex-col overflow-clip rounded-[min(32px,var(--radius-3xl))] bg-overlay shadow-overlay outline-none",
                  top() === undefined && !props.steps && "my-auto",
                  widths[props.size ?? "md"],
                  props.class,
                ]}
                {...backdropped}
                onInteractOutside={topOnly(() => frame)}
                onCloseAutoFocus={closeFocus}
                // On desktop the body's first control before Close, so typing and Enter go to the form;
                // on phones the dialog itself, so the keyboard stays down.
                onOpenAutoFocus={openFocus((el) =>
                  desktop()
                    ? (el.querySelector<HTMLElement>("[autofocus]") ??
                      body?.querySelector<HTMLElement>(CONTROL) ??
                      el.querySelector<HTMLElement>(CONTROL))
                    : null,
                )}
              >
                <Show
                  when={!props.untitled}
                  fallback={<Dialog.Title class="sr-only">{props.title}</Dialog.Title>}
                >
                  <div class="flex items-center gap-3 px-6 pt-5 pb-2">
                    <NoticeSlot class="flex-1">
                      <Dialog.Title class="min-w-0 flex-1 align-middle text-lg font-semibold wrap-break-word text-foreground">
                        {props.title}
                      </Dialog.Title>
                      {props.actions}
                    </NoticeSlot>
                    <Show when={!props.required}>
                      <Button
                        variant="ghost"
                        label="Close"
                        class="-mr-2 shrink-0"
                        onClick={() => props.onOpenChange(false)}
                      >
                        <Icon of={X} />
                      </Button>
                    </Show>
                  </div>
                </Show>
                <div
                  ref={body}
                  class="mt-2 flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-6 pt-[3px] pb-5 text-sm leading-[1.43] text-foreground"
                >
                  {props.children}
                </div>
                <Show when={props.footer}>
                  <div class="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-separator px-6 pt-3 pb-5">
                    {props.footer}
                  </div>
                </Show>
              </Dialog.Content>
            </div>
          </div>
        </Dialog.Portal>
      </Show>
    </Dialog>
  );
}

/** A dialog's one row of actions: Cancel then the primary on the right, any other action in `leading` on the left. */
export const DialogFooter = (props: { children: JSX.Element; leading?: JSX.Element }) => (
  <div class="flex w-full flex-wrap items-center justify-end gap-2">
    <Show when={props.leading}>
      <div class="mr-auto flex gap-2">{props.leading}</div>
    </Show>
    {props.children}
  </div>
);
