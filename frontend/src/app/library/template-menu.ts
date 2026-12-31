import type { LibraryTemplate, CapabilitySet } from "../../api/types.gen";
import type { MenuItem } from "../../ui/menus/menu";
import { byLabel } from "../../ui/menus/menu-items";
import { firstLine, recordLine } from "./record-line";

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

/** The templates that sit under the folders, in none themselves, A–Z. */
export const looseTemplates = (styles: LibraryTemplate[]) =>
  byLabel(styles.filter((s) => !s.group && !s.uncensored));

/** What a template's row says under its name. */
export const templateLine = (s: LibraryTemplate) =>
  recordLine(s.description, firstLine(s.instruction));

/**
 * Library templates as a menu's rows, each with what `press` makes it do: a row per folder, then those in no folder.
 * A folder's row runs its Pick for Me, with no line of its own, as every folder's would read alike, and its arrow opens the rest;
 * one without opens alone.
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
    ...templateFolders(styles).map(({ label, list }): MenuItem => {
      const pick = list.find((s) => s.pick),
        rest = list.filter((s) => s !== pick).map(row);
      return {
        ...(pick && { ...press(pick), split: true }),
        label,
        items: rest.length ? rest : undefined,
      };
    }),
    ...looseTemplates(styles).map(row),
  ];
};

/** Whether a template may run for an action, Edit or Recreate, or Animate an image or Extend a clip; one naming no actions allows both. */
export const allows = (s: LibraryTemplate, action: "animate" | "edit" | "extend" | "recreate") =>
  !s.actions?.length || s.actions.includes(action);

/** Whether a video model has what a modifier needs of it. */
export const suits = (s: LibraryTemplate, caps: CapabilitySet | undefined) =>
  !s.needs || !!(s.needs === "cuts" ? caps?.cuts : caps?.audio);

/** The modifiers left once `s` is ticked: those it can't join go, whichever of the two says so. */
export const joining = (ticked: string[], s: LibraryTemplate, all: LibraryTemplate[]) =>
  ticked.filter((id) => id !== s.opposes && all.find((t) => t.id === id)?.opposes !== s.id);

/** The modifiers ticked once one is ticked or unticked; ticking one unticks those it can't join. */
export const toggled = (ticked: string[], s: LibraryTemplate, all: LibraryTemplate[]) =>
  ticked.includes(s.id) ? ticked.filter((id) => id !== s.id) : [...joining(ticked, s, all), s.id];
