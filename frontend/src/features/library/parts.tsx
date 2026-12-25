import type { LibraryEntry } from "../../api/types.gen";
import { shortDate } from "../../lib/format";
import { recordLine } from "../../lib/record-line";

/** The fields Library's record kinds keep in `data`; each kind uses its own. */
export type RecordData = {
  actions?: string[];
  base?: string;
  compareOnOff?: boolean;
  cover?: number;
  defaults?: Record<string, string | number | boolean>;
  enabled?: boolean;
  fallback?: string;
  family?: string;
  /** The fields Fill Details filled, each with who gave it (found or suggested) and its value. */
  filled?: Record<string, { by: "found" | "suggested"; value: unknown }>;
  guidance?: string;
  instruction?: string;
  kind?: string;
  loras?: { name: string; strength: number }[];
  model?: string;
  modifier?: boolean;
  negative?: string;
  note?: string;
  parts?: string[];
  referenceIds?: number[];
  role?: string;
  section?: string;
  slider?: { positive: string; negative: string };
  source?: string;
  strength?: number;
  strengthRange?: number[];
  tags?: string[];
  triggers?: string[];
};
/** The fields Fill Details fills, by name. */
export const FIELDS: Record<string, string> = {
  base: "Base Model",
  description: "Description",
  family: "Family",
  name: "Name",
  role: "Role",
  source: "Source",
  tags: "Tags",
  triggers: "Trigger Words",
};
export const dataOf = (e: Pick<LibraryEntry, "data">) => (e.data ?? {}) as RecordData;

/** What a LoRA row says of it: its description, else its trigger words. */
export const loraLine = (l: { description?: string; triggers?: string[] }) =>
  recordLine(l.description, l.triggers?.length ? `Trigger: ${l.triggers.join(", ")}` : "");

/** A saved record's version and last save, as its row ends: "v3 · Updated 6 Dec". */
export const savedLine = (e?: Pick<LibraryEntry, "savedAt" | "version">) =>
  e?.savedAt
    ? `v${e.version} · Updated\u00a0${shortDate(new Date(e.savedAt)).replaceAll(" ", "\u00a0")}`
    : "";
