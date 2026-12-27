import type { DreamProject, DreamProjectInput } from "../../api/types.gen";
import { castNames, limitBadges, type LimitNames } from "./limits";

type TextField = "description" | "avoid" | "styles" | "animationTheme";

/** One field a suggestion changes: its label and its text before and after. */
type FieldChange = { label: string; before: string; after: string };

const turns = (p: Pick<DreamProjectInput, "enabled" | "favoured">) =>
  !p.enabled ? "Disabled" : p.favoured ? "Higher Priority" : "Enabled";

/** Reads a text field of a project or a draft. */
const textOf = (p: DreamProjectInput | DreamProject | undefined, field: TextField) =>
  (field === "animationTheme" ? p?.animationTheme : p?.brief[field]) ?? "";

/** What a suggestion changes against the project as it stands, or a new project's own brief and limits. */
export function fieldChanges(
  before: DreamProject | undefined,
  after: DreamProjectInput,
  names: LimitNames,
  template: (saved: string) => string,
): FieldChange[] {
  const text = (label: string, field: TextField) => ({
    label,
    before: textOf(before, field),
    after: textOf(after, field),
  });
  const limits = (p?: DreamProjectInput | DreamProject) =>
    p ? limitBadges(p.constraints, names).join(" · ") : "";
  return [
    text("Brief", "description"),
    text("Avoid", "avoid"),
    text("Styles", "styles"),
    {
      label: "Animate Template",
      before: template(textOf(before, "animationTheme")),
      after: template(textOf(after, "animationTheme")),
    },
    {
      label: "Preferred LoRAs",
      before: (before?.brief.loras ?? []).map(names.lora).join(", "),
      after: (after.brief.loras ?? []).map(names.lora).join(", "),
    },
    {
      label: "Cast",
      before: castNames(before?.cast, names).join(", "),
      after: castNames(after.cast, names).join(", "),
    },
    ...(before ? [{ label: "Status", before: turns(before), after: turns(after) }] : []),
    { label: "Generation Limits", before: limits(before), after: limits(after) },
  ].filter((c) => c.before !== c.after);
}
