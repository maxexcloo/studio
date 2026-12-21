import type { LibraryTemplate } from "../../api/types.gen";
import { firstLine, recordLine } from "../../lib/record-line";
import type { MenuItem } from "../../ui/menu";
import { byLabel } from "../../ui/menu-items";

/** Library templates A–Z: ungrouped ones as rows, the rest in a submenu per group. */
export function templateGroups(
  styles: LibraryTemplate[],
  run: (s: LibraryTemplate) => void,
): MenuItem[] {
  const row = (s: LibraryTemplate): MenuItem => ({
    label: s.name,
    description: recordLine(s.description, firstLine(s.instruction)),
    onSelect: () => run(s),
  });
  const groups = new Map<string, LibraryTemplate[]>();
  for (const s of styles) if (s.group) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  return byLabel([
    ...styles.filter((s) => !s.group).map(row),
    ...[...groups].map(([label, list]) => ({ label, items: byLabel(list).map(row) })),
  ]);
}

/** Whether a change template may run for an action; one naming no actions allows both. */
export const allows = (s: LibraryTemplate, action: "edit" | "recreate") =>
  !s.actions?.length || s.actions.includes(action);
