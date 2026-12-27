import { Popover } from "@kobalte/core/popover";
import type { JSX } from "@solidjs/web";
import { createSignal, merge, Show, untrack } from "solid-js";

import { attached } from "../lib/ref";
import { desktop } from "../lib/viewport";
import { closeFocus, focus, topOnly, useOverlay } from "./overlay";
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
  /** Compact control or badge placed right beside the title. */
  titleAside?: JSX.Element;
  /** As a phone's sheet, full height from the start; as a popover as tall as its content, never shrinking while open, so a search narrowing its list leaves it be. */
  tall?: boolean;
  /**
   * As a popover, a fixed height for content that fills it and scrolls in parts of its own. Too wide
   * for its trigger, it opens from the `data-popup-anchor` around it instead, as the composer's does
   * above the composer and within its edges.
   */
  fill?: boolean;
  /** The trigger already names it, so the anchored popover shows no title (phones' sheets keep theirs). */
  untitled?: boolean;
  /** Opens again when history returns to the page a link inside it left. */
  reopens?: boolean;
};

/** A chip popup: anchored on desktop, a bottom sheet on phones. */
export function Popup(props: PopupProps) {
  const [open, setOpen] = createSignal(false);
  let trigger: HTMLElement | undefined, content: HTMLDivElement | undefined;
  const close = () => setOpen(false);
  // Sheets take their own entry, so only the anchored popover needs one here.
  const reopen = untrack(() => props.reopens) ? () => setOpen(true) : undefined;
  useOverlay(() => open() && (desktop() || !!props.floating), close, { reopen });
  const footer = () => (typeof props.footer === "function" ? props.footer(close) : props.footer);
  // The tallest a tall popover has been since it opened, as `--held`.
  const hold = () =>
    attached((el: HTMLElement) => {
      let held = 0;
      const observer = new ResizeObserver(() => {
        if (!open()) return;
        held = props.tall ? Math.max(held, el.offsetHeight) : 0;
        el.style.setProperty("--held", `${held}px`);
      });
      observer.observe(el);
      return () => observer.disconnect();
    });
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
            titleAside={props.titleAside}
            footer={footer()}
            actions={props.actions}
            tall={props.tall}
            reopens={props.reopens}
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
        anchorRef={() =>
          (props.fill && trigger?.closest<HTMLElement>("[data-popup-anchor]")) || undefined
        }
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
            ref={content}
            tabindex="-1"
            // A press or focus on a layer opened over it, such as a preview, is that layer's alone.
            onInteractOutside={topOnly(() => content)}
            onCloseAutoFocus={closeFocus}
            onEscapeKeyDown={() => focus(trigger)}
            class="popover z-(--layer-popover)"
          >
            {/* This frame sizes and clips rather than the popover, which holds the popups opened from inside it. */}
            <div
              ref={hold()}
              class={[
                "flex flex-col overflow-clip rounded-[inherit]",
                // Over the composer it is never wider than it.
                props.fill ? "max-w-(--kb-popper-anchor-width)" : "max-w-[calc(100vw-1rem)]",
                props.class ?? "w-80",
                { "min-h-(--held)": props.tall },
                props.fill
                  ? "h-[min(70vh,42rem,var(--kb-popper-content-available-height,100vh))]"
                  : "max-h-[min(70vh,42rem,var(--kb-popper-content-available-height,100vh))]",
              ]}
            >
              <Show
                when={!props.untitled}
                fallback={<Popover.Title class="sr-only">{props.title}</Popover.Title>}
              >
                <div class="flex min-h-8 shrink-0 items-center justify-between gap-2 px-4 pt-3">
                  <div class="flex min-w-0 items-center gap-2">
                    <Popover.Title class="truncate text-lg font-semibold">
                      {props.title}
                    </Popover.Title>
                    {props.titleAside}
                  </div>
                  {props.actions}
                </div>
              </Show>
              <div
                data-popover
                class={[
                  "min-h-0 flex-1 px-4 pb-4",
                  props.untitled ? "pt-4" : "pt-2",
                  props.fill ? "flex flex-col" : "overflow-y-auto overscroll-contain",
                  // Loading and empty states centre in the height it holds.
                  { "flex flex-col": props.tall },
                ]}
              >
                {props.children(close)}
              </div>
              <Show when={footer()}>
                <div class="flex shrink-0 items-center justify-end gap-2 border-t border-separator px-4 py-2">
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
