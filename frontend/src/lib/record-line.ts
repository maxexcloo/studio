/**
 * The line under a record's name in every list, menu and picker: its description, else a readable
 * `fallback` (never a raw ID). Names come from their own lookups; this only says what a record is.
 */
export const recordLine = (description: string | undefined, fallback = "") =>
  description?.trim() || fallback;
/** A model's fallback: family · kind (· Cloud); a list grouped by family leaves the family out. */
export const modelLine = (
  m: { family?: string; kind?: string; cloud?: boolean },
  grouped = false,
) => [!grouped && m.family, m.kind, m.cloud && "Cloud"].filter(Boolean).join(" · ");
/** A template's or style's fallback: the first line of its instruction. */
export const firstLine = (text?: string) => text?.trim().split("\n")[0] ?? "";
/** A chat model's line: what it reads and whether it thinks, as a media model's abilities. */
export const chatLine = (m: { images?: boolean; documents?: boolean; reasoning?: boolean }) =>
  [m.images && "Reads Images", m.documents && "Reads Documents", m.reasoning && "Thinks"]
    .filter(Boolean)
    .join(" · ");
