import type {
  LibraryEntry,
  LibraryNeed,
  LibrarySpeech,
  LibraryTemplateGroup,
} from "../../api/types.gen";
import { dayLabel } from "../../lib/values/format";
import type { Stat } from "../../ui/rows/stat-table";
import { recordLine } from "./record-line";

/** The fields Library's record kinds keep in `data`; each kind uses its own. */
export type RecordData = {
  actions?: string[];
  /** The shape a template made for one screen asks for, as 9:16. */
  aspect?: string;
  base?: string;
  /** What a cloud model takes, over what Studio knows of it. */
  cloud?: {
    aspects?: string[];
    audio?: boolean;
    edit?: boolean;
    endFrame?: boolean;
    qualities?: string[];
    references?: number;
    resolutions?: string[];
  };
  compareOnOff?: boolean;
  cover?: number;
  /** A guide's models hold people and places across a cut. */
  cuts?: boolean;
  defaults?: Record<string, string | number | boolean>;
  /** Use in Dream; unset, a local model joins in and a cloud one doesn't. */
  dream?: boolean;
  dynamic?: boolean;
  enabled?: boolean;
  fallback?: string;
  family?: string;
  /** The fields Fill Details filled, each with who gave it (found or suggested) and its value. */
  filled?: Record<string, { by: "found" | "suggested"; value: unknown }>;
  /** The form a guide's models take their prompts in. */
  format?: "prose" | "sections";
  /** A template that keeps apart from recent work. */
  fresh?: boolean;
  group?: LibraryTemplateGroup;
  guidance?: string;
  instruction?: string;
  kind?: string;
  loras?: { name: string; strength: number }[];
  model?: string;
  modifier?: boolean;
  /** What a modifier takes of a video model, and the modifier it can't join. */
  needs?: LibraryNeed;
  negative?: string;
  note?: string;
  /** A template that leads its menu and finds its idea in the picture. */
  open?: boolean;
  opposes?: string;
  parts?: string[];
  /** A template that chooses among its folder's. */
  pick?: boolean;
  referenceIds?: number[];
  role?: string;
  section?: string;
  slider?: { positive: string; negative: string };
  source?: string;
  /** Who talks in a clip an Animate template makes. */
  speech?: LibrarySpeech;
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
/** What a LoRA does in a stack. */
export const ROLES = [
  "Character",
  "Concept",
  "Edit",
  "Enhancer",
  "Motion",
  "Pose",
  "Speed",
  "Style",
].map((label) => ({ value: label.toLowerCase(), label }));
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
