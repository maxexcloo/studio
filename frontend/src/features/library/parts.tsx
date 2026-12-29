import type { LibraryEntry, LibraryTemplateGroup } from "../../api/types.gen";
import { dayLabel } from "../../lib/format";
import { recordLine } from "../../lib/record-line";
import type { Stat } from "../../ui/stat-table";

/** The fields Library's record kinds keep in `data`; each kind uses its own. */
export type RecordData = {
  actions?: string[];
  base?: string;
  compareOnOff?: boolean;
  cover?: number;
  defaults?: Record<string, string | number | boolean>;
  /** Use in Dream; unset, a local model joins in and a cloud one doesn't. */
  dream?: boolean;
  dynamic?: boolean;
  enabled?: boolean;
  fallback?: string;
  family?: string;
  /** The fields Fill Details filled, each with who gave it (found or suggested) and its value. */
  filled?: Record<string, { by: "found" | "suggested"; value: unknown }>;
  group?: LibraryTemplateGroup;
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
  speed?: string;
  strength?: number;
  strengthRange?: number[];
  tags?: string[];
  triggers?: string[];
  /** The model that stands in for it where an account prefers uncensored ones. */
  uncensoredVersion?: string;
};
/** The fields Fill Details fills, by name. */
export const FIELDS: Record<string, string> = {
  base: "Base Model",
  description: "Description",
  family: "Family",
  name: "Name",
  role: "Role",
  source: "Source",
  strength: "Default Strength",
  strengthRange: "Strengths",
  tags: "Tags",
  triggers: "Trigger Words",
};
export const dataOf = (e: Pick<LibraryEntry, "data">) => (e.data ?? {}) as RecordData;

/** What a LoRA row says of it: its description, else its trigger words. */
export const loraLine = (l: { description?: string; triggers?: string[] }) =>
  recordLine(l.description, l.triggers?.length ? `Trigger: ${l.triggers.join(", ")}` : "");

/** A saved record's version and last save, as its row's facts end. */
export const savedFacts = (e?: Pick<LibraryEntry, "savedAt" | "version">): Stat[] =>
  e?.savedAt
    ? [
        ["Version", String(e.version)],
        ["Updated", dayLabel(e.savedAt)],
      ]
    : [];
