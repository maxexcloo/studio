import type { DreamProject, DreamProjectInput, DreamProposal } from "../../../api/types.gen";
import { castNames, limitBadges, type LimitNames } from "./limits";

/** Whether a suggestion brings a project, new or deleted, rather than changing one there is. */
export const bringsProject = (p: DreamProposal) => p.kind === "restore" || !p.projectId;
/** Accepting a suggestion, by what it does. */
export const acceptLabel = (p?: DreamProposal) =>
  p?.kind === "restore" ? "Restore" : p && bringsProject(p) ? "Start" : "Accept";

type TextField = "description" | "avoid" | "styles" | "animationTheme";

/** One field a suggestion changes: its label and its text before and after. */
type FieldChange = { label: string; before: string; after: string };

const turns = (p: Pick<DreamProjectInput, "enabled" | "favoured">) =>
  !p.enabled ? "Disabled" : p.favoured ? "Higher Priority" : "Enabled";

/** Reads a text field of a project or a draft. */
const textOf = (p: DreamProjectInput | DreamProject, field: TextField) =>
  (field === "animationTheme" ? p.animationTheme : p.brief[field]) ?? "";

/** What a suggestion changes against the project as it stands. */
export function fieldChanges(
  before: DreamProject,
  after: DreamProjectInput,
  names: LimitNames,
  template: (saved: string) => string,
): FieldChange[] {
  const text = (label: string, field: TextField) => ({
    label,
    before: textOf(before, field),
    after: textOf(after, field),
  });
  const limits = (p: DreamProjectInput | DreamProject) =>
    limitBadges(p.constraints, names).join(" · ");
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
      before: (before.brief.loras ?? []).map(names.lora).join(", "),
      after: (after.brief.loras ?? []).map(names.lora).join(", "),
    },
    {
      label: "Cast",
      before: castNames(before.cast, names).join(", "),
      after: castNames(after.cast, names).join(", "),
    },
    { label: "Status", before: turns(before), after: turns(after) },
    { label: "Generation Limits", before: limits(before), after: limits(after) },
  ].filter((c) => c.before !== c.after);
}
