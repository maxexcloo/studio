import { ContextMenu as KContextMenu } from "@kobalte/core/context-menu";
import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";

import { HOLD_MS } from "../../lib/gestures/drag";
import { useDismiss } from "../../lib/history/back";
import { holdClick } from "../layers/backdrop";
import { closeFocus } from "../layers/overlay";
import { closing, Items, LIST, type MenuItem, opening, PANEL, WIDTH } from "./menu";
import { scrollList } from "./menu-scroll";

/**
 * One context menu for a whole area: `items` builds the menu for whatever was right-clicked, held
 * on a phone or reached by the Menu key or Shift+F10, so children carry no menu of their own. The
 * tap that ends a hold that opened the menu doesn't reach the children.
 */
export function ContextMenu(props: {
  items: () => MenuItem[];
  children: JSX.Element;
  class?: string;
}) {
  const [open, setOpen] = createSignal(false);
  // Kobalte's context menu isn't controlled, so Back, or another menu opening, dismisses it as Escape does.
  const close = () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  useDismiss(open, close);
  let hold = 0,
    holding = false,
    ending: ReturnType<typeof holdClick> | undefined,
    sx = 0,
    sy = 0;
  const stop = () => clearTimeout(hold);
  return (
    <KContextMenu
      slide
      overlap
      overflowPadding={8}
      onOpenChange={(next) => {
        if (!next) closing(close);
        setOpen(next);
      }}
    >
      <KContextMenu.Trigger
        as="div"
        class={props.class}
        ref={(el: HTMLElement) => {
          ending = holdClick(el);
        }}
        // Children decline the menu by cancelling the event, so a hold they decline stays a tap.
        onContextMenu={(e: MouseEvent) => {
          if (e.defaultPrevented) return;
          // Before Kobalte opens this one, while the other is still the top layer Escape reaches.
          opening(close);
          if (holding) ending?.hold();
        }}
        onPointerDown={(e: PointerEvent) => {
          stop();
          if (e.pointerType === "mouse" || !e.isPrimary) return;
          sx = e.clientX;
          sy = e.clientY;
          const el = e.target as HTMLElement;
          hold = window.setTimeout(() => {
            holding = true;
            el.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: sx,
                clientY: sy,
              }),
            );
            holding = false;
          }, HOLD_MS);
        }}
        onPointerMove={(e: PointerEvent) =>
          Math.hypot(e.clientX - sx, e.clientY - sy) >= 8 && stop()
        }
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        {props.children}
      </KContextMenu.Trigger>
      <KContextMenu.Portal>
        <KContextMenu.Content
          onCloseAutoFocus={closeFocus}
          ref={scrollList}
          class={[
            PANEL,
            WIDTH,
            "z-(--layer-popover) max-h-[min(32rem,70vh)] min-w-56 md:max-h-[calc(100svh-1rem)]",
          ]}
        >
          <div class={LIST}>
            <Items items={props.items()} />
          </div>
        </KContextMenu.Content>
      </KContextMenu.Portal>
    </KContextMenu>
  );
}
