import type { DreamProject, DreamProjectInput } from "../../api/types.gen";
import { limitBadges, type LimitNames } from "./limits";

/** The project fields a suggestion can change that read as text, which Edit can rewrite. */
export type TextField = "description" | "avoid" | "styles" | "animationTheme";

/** One field a suggestion changes: its label, its text before and after, and whether it's editable. */
type FieldChange = { label: string; before: string; after: string; text?: TextField };

const turns = (p?: Pick<DreamProjectInput, "enabled" | "favoured">) =>
  !p ? "" : !p.enabled ? "Disabled" : p.favoured ? "Higher Priority" : "Enabled";

/** Reads a text field of a project or a draft. */
export const textOf = (p: DreamProjectInput | DreamProject | undefined, field: TextField) =>
  (field === "animationTheme" ? p?.animationTheme : p?.brief[field]) ?? "";

/** Writes a text field into a draft. */
export const withText = (
  d: DreamProjectInput,
  field: TextField,
  value: string,
): DreamProjectInput =>
  field === "animationTheme"
    ? { ...d, animationTheme: value }
    : { ...d, brief: { ...d.brief, [field]: value } };

/** What a suggestion changes against the project as it stands, or everything for a new project. */
export function fieldChanges(
  before: DreamProject | undefined,
  after: DreamProjectInput,
  names: LimitNames,
): FieldChange[] {
  const text = (label: string, field: TextField) => ({
    label,
    before: textOf(before, field),
    after: textOf(after, field),
    text: field,
  });
  const limits = (p?: DreamProjectInput | DreamProject) =>
    p ? limitBadges(p.constraints, names).join(" · ") : "";
  return [
    text("Brief", "description"),
    text("Avoid", "avoid"),
    text("Styles", "styles"),
    text("Animation", "animationTheme"),
    {
      label: "LoRAs",
      before: (before?.brief.loras ?? []).join(", "),
      after: (after.brief.loras ?? []).join(", "),
    },
    { label: "Turns", before: turns(before), after: turns(after) },
    { label: "Limits", before: limits(before), after: limits(after) },
  ].filter((c) => c.before !== c.after);
}
