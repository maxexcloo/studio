/**
 * The line under a record's name in every list, menu and picker: its description, else a readable
 * `fallback` (never a raw ID). Names come from their own lookups; this only says what a record is.
 */
export const recordLine = (description: string | undefined, fallback = "") =>
  description?.trim() || fallback;
/** A template's or style's fallback: the first line of its instruction. */
export const firstLine = (text?: string) => text?.trim().split("\n")[0] ?? "";
