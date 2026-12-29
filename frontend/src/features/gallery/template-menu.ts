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

/** The templates that sit above the folders, in none themselves, A–Z. */
export const looseTemplates = (styles: LibraryTemplate[]) =>
  byLabel(styles.filter((s) => !s.group && !s.uncensored));

/** What a template's row says under its name. */
export const templateLine = (s: LibraryTemplate) =>
  recordLine(s.description, firstLine(s.instruction));

/**
 * Library templates as a menu's rows, each with what `press` makes it do: those in no folder, then a row per folder.
 * A folder's row runs its Pick for Me, whose line it carries, and its arrow opens the rest; one without opens alone.
 */
export const templateGroups = (
  styles: LibraryTemplate[],
  press: (s: LibraryTemplate) => Pick<MenuItem, "onSelect" | "several">,
): MenuItem[] => {
  const row = (s: LibraryTemplate): MenuItem => ({
    label: s.name,
    description: templateLine(s),
    ...press(s),
  });
  return [
    ...looseTemplates(styles).map(row),
    ...templateFolders(styles).map(({ label, list }): MenuItem => {
      const pick = list.find((s) => s.pick),
        rest = list.filter((s) => s !== pick).map(row);
      return {
        ...(pick && { ...row(pick), split: true }),
        label,
        items: rest.length ? rest : undefined,
      };
    }),
  ];
};

/** Whether a change template may run for an action; one naming no actions allows both. */
export const allows = (s: LibraryTemplate, action: "edit" | "recreate") =>
  !s.actions?.length || s.actions.includes(action);

/** Whether a video model has what a modifier needs of it. */
export const suits = (s: LibraryTemplate, caps: QueueCapabilities | undefined) =>
  !s.needs || !!(s.needs === "cuts" ? caps?.cuts : caps?.audio);

/** The modifiers left once `s` is ticked: those it can't join go, whichever of the two says so. */
export const joining = (ticked: string[], s: LibraryTemplate, all: LibraryTemplate[]) =>
  ticked.filter((id) => id !== s.opposes && all.find((t) => t.id === id)?.opposes !== s.id);

/** The modifiers ticked once one is ticked or unticked; ticking one unticks those it can't join. */
export const toggled = (ticked: string[], s: LibraryTemplate, all: LibraryTemplate[]) =>
  ticked.includes(s.id) ? ticked.filter((id) => id !== s.id) : [...joining(ticked, s, all), s.id];
