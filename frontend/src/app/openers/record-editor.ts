// The Library record being edited, which Civitai opens too; the editor itself is Library's.
import { createSignal } from "solid-js";

import type { LibraryEntry, LibraryFilled } from "../../api/types.gen";

export type EditorRequest = {
  entry: LibraryEntry;
  isNew?: boolean;
  /** A new record read from a file, which starts Not Reviewed like anything else brought in. */
  imported?: boolean;
  versions?: boolean;
  /** The fields Fill Details found or suggested, named in a line above the form. */
  filled?: Pick<LibraryFilled, "found" | "suggested">;
  /** One of several checked in turn, which Skip and Save & Mark Reviewed move on from. */
  step?: { title: string; next: () => Promise<void> };
};

export const [request, setRequest] = createSignal<EditorRequest>();
export const openEditor = (r?: EditorRequest) => setRequest(r);
/** What the editor was opened with, while it is open. */
export const opened = request;
export const editing = () => !!request();
