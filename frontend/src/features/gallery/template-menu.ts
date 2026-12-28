import type { LibraryTemplate, QueueCapabilities } from "../../api/types.gen";
import { firstLine, recordLine } from "../../lib/record-line";
import type { MenuItem } from "../../ui/menu";
import { byLabel } from "../../ui/menu-items";

const UNCENSORED = "Uncensored";

/**
 * Library templates in the folders every menu shows them under, A–Z, each opening with its Pick for
 * Me. An uncensored one sits under Uncensored, whatever its own folder.
 */
export function templateFolders(styles: LibraryTemplate[]) {
  const folders = new Map<string, LibraryTemplate[]>();
  for (const s of styles) {
    const label = s.uncensored ? UNCENSORED : s.group;
    if (label) folders.set(label, [...(folders.get(label) ?? []), s]);
  }
  return byLabel(
    [...folders].map(([label, list]) => ({
      label,
      list: byLabel(list).sort((a, b) => Number(!!b.pick) - Number(!!a.pick)),
    })),
  );
}

/** What a template's row says under its name. */
export const templateLine = (s: LibraryTemplate) =>
  recordLine(s.description, firstLine(s.instruction));

/** Library templates as a submenu per folder, each row with what `press` makes it do. */
export const templateGroups = (
  styles: LibraryTemplate[],
  press: (s: LibraryTemplate) => Pick<MenuItem, "onSelect" | "several">,
): MenuItem[] =>
  templateFolders(styles).map(({ label, list }) => ({
    label,
    items: list.map((s) => ({
      label: s.name,
      description: templateLine(s),
      ...press(s),
    })),
  }));

/** Whether a change template may run for an action; one naming no actions allows both. */
export const allows = (s: LibraryTemplate, action: "edit" | "recreate") =>
  !s.actions?.length || s.actions.includes(action);

/** Whether a video model has what a modifier needs of it. */
export const suits = (s: LibraryTemplate, caps: QueueCapabilities | undefined) =>
  !s.needs || !!(s.needs === "cuts" ? caps?.cuts : caps?.audio);

/** The modifiers ticked once one is ticked or unticked; ticking one unticks the one it opposes. */
export const toggled = (ticked: string[], s: LibraryTemplate) =>
  ticked.includes(s.id)
    ? ticked.filter((id) => id !== s.id)
    : [...ticked.filter((id) => id !== s.opposes), s.id];
