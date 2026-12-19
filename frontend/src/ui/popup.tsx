import { Popover } from "@kobalte/core/popover";
import type { JSX } from "@solidjs/web";
import { createSignal, merge, Show } from "solid-js";

import { desktop } from "../lib/viewport";
import { closeFocus, focus, useOverlay } from "./overlay";
import { Sheet } from "./sheet";

type PopupProps = {
  /** Renders the trigger; spread the props onto a button. */
  trigger: (props: { onClick?: () => void } & Record<string, unknown>) => JSX.Element;
  title: string;
  children: (close: () => void) => JSX.Element;
  placement?: "top-start" | "top-end" | "bottom-start" | "bottom-end";
  class?: string;
  /** Phones keep the anchored popover for small choices rather than a sheet. */
  floating?: boolean;
  footer?: JSX.Element | ((close: () => void) => JSX.Element);
  /** Controls on the title's row. */
  actions?: JSX.Element;
  /** As a phone's sheet, full height from the start, so content arriving doesn't resize it. */
  tall?: boolean;
  /** The trigger already names it, so the anchored popover shows no title (phones' sheets keep theirs). */
  untitled?: boolean;
};

/** A chip popup: anchored on desktop, a bottom sheet on phones (studio's ChipPopup). */
export function Popup(props: PopupProps) {
  const [open, setOpen] = createSignal(false);
  let trigger: HTMLElement | undefined;
  const close = () => setOpen(false);
  // Sheets take their own entry, so only the anchored popover needs one here.
  useOverlay(() => open() && (desktop() || !!props.floating), close);
  const footer = () => (typeof props.footer === "function" ? props.footer(close) : props.footer);
  return (
    <Show
      when={desktop() || props.floating}
      fallback={
        <>
          {props.trigger({
            onClick: () => setOpen(true),
            "aria-haspopup": "dialog",
            "aria-expanded": open() ? "true" : "false",
          })}
          <Sheet
            open={open()}
            onOpenChange={setOpen}
            title={props.title}
            footer={footer()}
            actions={props.actions}
            tall={props.tall}
          >
            {props.children(close)}
          </Sheet>
        </>
      }
    >
      <Popover
        open={open()}
        onOpenChange={setOpen}
        placement={props.placement ?? "top-start"}
        gutter={8}
      >
        <Popover.Trigger
          as={(p: { ref?: unknown }) =>
            props.trigger(merge(p, { ref: [p.ref, (el: HTMLElement) => (trigger = el)] }))
          }
        />
        {/* Inside a sheet the popup joins its dialog, so the sheet's modal hiding leaves it readable. */}
        <Popover.Portal mount={trigger?.closest<HTMLElement>("[role=dialog]") ?? undefined}>
          {/* Escape returns focus to the trigger, so a second Escape reaches the layer beneath. */}
          <Popover.Content
            tabindex="-1"
            onCloseAutoFocus={closeFocus}
            onEscapeKeyDown={() => focus(trigger)}
            class={[
              "popover z-(--layer-popover) max-w-[calc(100vw-1rem)] data-closed:pointer-events-none motion-safe:data-expanded:animate-[popover-enter_150ms_var(--ease-out)] motion-safe:data-closed:animate-[popover-exit_100ms_var(--ease-out)_forwards]",
              props.class ?? "w-80",
            ]}
          >
            <div class="max-h-[min(60vh,36rem)] overflow-y-auto overscroll-contain p-4 outline-none">
              <Show
                when={!props.untitled || props.actions}
                fallback={<Popover.Title class="sr-only">{props.title}</Popover.Title>}
              >
                <div class="flex min-h-8 items-center justify-between gap-2">
                  <Popover.Title
                    class={props.untitled ? "sr-only" : "truncate text-lg font-semibold"}
                  >
                    {props.title}
                  </Popover.Title>
                  {props.actions}
                </div>
              </Show>
              {props.children(close)}
              <Show when={footer()}>
                <div class="mt-3 flex justify-end gap-2 border-t border-separator pt-3">
                  {footer()}
                </div>
              </Show>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover>
    </Show>
  );
}
