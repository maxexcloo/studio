// The Undo offered after a change on iPhone: one at a time, the newest replacing the last.
import { createStore } from "@/state/store";

export type UndoOffer = { message: string; undo: () => void };

export const undoOffer = createStore<UndoOffer | null>(null);

export const offerUndo = (offer: UndoOffer) => undoOffer.set(offer);
