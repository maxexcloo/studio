import { ContextMenu as KContextMenu } from "@kobalte/core/context-menu";
import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";

import { useBack } from "../../lib/back";
import { Items, type MenuItem } from "../../ui/menu";

/**
 * One context menu for a whole grid: `items` builds the menu for whatever was right-clicked (or
 * reached by the Menu key or Shift+F10), so tiles carry no menu of their own.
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
  return (
    <KContextMenu
      slide
      overflowPadding={8}
      onOpenChange={(next) => {
        setOpen(next);
        props.onOpenChange?.(next);
      }}
    >
      <KContextMenu.Trigger as="div" class={props.class}>
        {props.children}
      </KContextMenu.Trigger>
      <KContextMenu.Portal>
        <KContextMenu.Content class="dropdown__popover popover z-[70] max-h-[min(32rem,70vh)] min-w-56 overflow-y-auto">
          <div class="menu p-1">
            <Items items={props.items()} />
          </div>
        </KContextMenu.Content>
      </KContextMenu.Portal>
    </KContextMenu>
  );
}
