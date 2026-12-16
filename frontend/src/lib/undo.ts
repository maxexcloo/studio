import { toast } from "../ui/toast";

/** A notification with Undo that stays long enough to reach. */
export const undoable = (message: string, undo: () => void) =>
  toast(message, { duration: 8000, action: { label: "Undo", onClick: undo } });
