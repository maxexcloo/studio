import { Redo2, Undo2 } from "lucide";
import { Show } from "solid-js";

import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Icon } from "../../ui/icon";
import { history, redoDraft, undoDraft } from "./draft";

/** Undo for the draft once it has any: a click undoes, Shift-click redoes, and a hold or right-click offers both. */
export const UndoButton = () => (
  <Show when={history().undo.length || history().redo.length}>
    <ContextMenu
      class="contents"
      items={() => [
        {
          label: "Undo",
          icon: <Icon of={Undo2} />,
          disabled: !history().undo.length,
          onSelect: undoDraft,
        },
        {
          label: "Redo",
          icon: <Icon of={Redo2} />,
          disabled: !history().redo.length,
          onSelect: redoDraft,
        },
      ]}
    >
      <Button
        variant="ghost"
        label="Undo"
        onClick={(e: MouseEvent) => (e.shiftKey ? redoDraft() : undoDraft())}
      >
        <Icon of={Undo2} />
      </Button>
    </ContextMenu>
  </Show>
);

/** Mod+Z undoes and Mod+Shift+Z redoes the draft, unless a text field takes them for its own text. */
export function undoKey(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return false;
  if ((e.target as HTMLElement).closest("input, textarea, [contenteditable=true]")) return false;
  e.preventDefault();
  if (e.shiftKey) redoDraft();
  else undoDraft();
  return true;
}
