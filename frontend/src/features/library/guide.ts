import type { LibraryEntry } from "../../api/types.gen";
import { blank, openEditor } from "./editor";

/**
 * Opens the guide filed under a model's key (its family, or its own ID without one) in the record
 * editor, or a new guide under that key, named `name`.
 */
export const openGuide = (guides: LibraryEntry[] | undefined, key: string, name: string) => {
  const guide = guides?.find((g) => g.id === key);
  openEditor(
    guide
      ? { entry: guide }
      : { entry: { ...blank("guides"), id: key, name, data: { instruction: "" } }, isNew: true },
  );
};
