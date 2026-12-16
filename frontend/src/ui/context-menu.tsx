import { ContextMenu as KContextMenu } from "@kobalte/core/context-menu";
import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";

import { useBack } from "../lib/back";
import { Items, type MenuItem, scrollList } from "./menu";

/** A phone hold opens the menu sooner than Kobalte's own 700 ms long press. */
const HOLD_MS = 400;

/**
 * One context menu for a whole area: `items` builds the menu for whatever was right-clicked, held
 * on a phone or reached by the Menu key or Shift+F10, so children carry no menu of their own. The
 * tap that ends a hold that opened the menu doesn't reach the children.
 */
export function ContextMenu(props: {
  items: () => MenuItem[];
  children: JSX.Element;
  class?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = createSignal(false);
  // Kobalte's context menu isn't controlled, so Back dismisses it as Escape does.
  useBack(open, () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  let hold = 0,
    holding = false,
    held = false,
    sx = 0,
    sy = 0;
  const stop = () => clearTimeout(hold);
  return (
    <KContextMenu
      slide
      overflowPadding={8}
      onOpenChange={(next) => {
        setOpen(next);
        props.onOpenChange?.(next);
      }}
    >
      <KContextMenu.Trigger
        as="div"
        class={props.class}
        ref={(el: HTMLElement) =>
          el.addEventListener(
            "click",
            (e) => {
              if (!held) return;
              held = false;
              e.stopPropagation();
              e.preventDefault();
            },
            { capture: true },
          )
        }
        // Children decline the menu by cancelling the event, so a hold they decline stays a tap.
        onContextMenu={(e: MouseEvent) => {
          if (holding && !e.defaultPrevented) held = true;
        }}
        onPointerDown={(e: PointerEvent) => {
          held = false;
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
          Math.hypot(e.clientX - sx, e.clientY - sy) > 8 && stop()
        }
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        {props.children}
      </KContextMenu.Trigger>
      <KContextMenu.Portal>
        <KContextMenu.Content
          ref={scrollList}
          class="dropdown__popover popover z-(--layer-menu) max-h-[min(32rem,70vh)] min-w-56 overflow-y-auto overscroll-none"
        >
          <div class="menu p-1">
            <Items items={props.items()} />
          </div>
        </KContextMenu.Content>
      </KContextMenu.Portal>
    </KContextMenu>
  );
}
