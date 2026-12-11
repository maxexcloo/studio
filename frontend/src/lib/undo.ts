import { toast } from "solid-sonner";

/** A banner with Undo that stays long enough to reach. */
export const undoable = (message: string, undo: () => void) =>
  toast(message, { duration: 8000, action: { label: "Undo", onClick: undo } });
