import { Redo2, Undo2, X } from "lucide";

import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { ContextMenu } from "../../../ui/menus/context-menu";
import { draftIsFresh, history, redoDraft, undoDraft } from "./draft";

/**
 * Clear while the draft holds anything, else Undo once there is something to undo, so one button
 * clears and puts back. Shift-click redoes, and a hold or right-click offers Undo, Redo and Clear.
 */
export function ClearUndoButton(props: { clear: () => void }) {
  const undoing = () => draftIsFresh() && history().undo.length > 0;
  return (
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
        {
          label: "Clear",
          icon: <Icon of={X} />,
          divider: true,
          disabled: draftIsFresh(),
          onSelect: props.clear,
        },
      ]}
    >
      <Button
        variant="ghost"
        label={undoing() ? "Undo" : "Clear"}
        disabled={draftIsFresh() && !undoing()}
        onClick={(e: MouseEvent) =>
          e.shiftKey ? redoDraft() : undoing() ? undoDraft() : props.clear()
        }
      >
        <Icon of={undoing() ? Undo2 : X} />
      </Button>
    </ContextMenu>
  );
}

/** Mod+Z undoes and Mod+Shift+Z redoes the draft, unless a text field takes them for its own text. */
export function undoKey(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return false;
  if ((e.target as HTMLElement).closest("input, textarea, [contenteditable=true]")) return false;
  e.preventDefault();
  if (e.shiftKey) redoDraft();
  else undoDraft();
  return true;
}
