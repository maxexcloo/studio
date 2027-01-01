import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, onSettled } from "solid-js";

// The one thing `src/ui` names of the API: a selection's rows hand whole items to what runs on them.
// oxlint-disable-next-line studio/feature-layers
import type { StoreMedia } from "../../api/types.gen";
import { collate } from "../../lib/lists/sort";
import type { MenuItem } from "./menu";

/** The selected items a menu's rows run on together, and what hears which of them failed once they have. */
export type Batch = { items: StoreMedia[]; done: (failed: number[]) => void };

/** A row's `several`: runs on each selected item that `can`, greyed where none can. */
export const each =
  (run: (m: StoreMedia) => unknown, can: (m: StoreMedia) => boolean = () => true) =>
  ({ items, done }: Batch) => {
    const able = items.filter(can);
    return {
      disabled: !able.length,
      onSelect: () => {
        able.forEach((m) => run(m));
        done([]);
      },
    };
  };

/** A row's press on an item, and on each of several. */
export const onEach = (
  m: StoreMedia,
  run: (m: StoreMedia) => unknown,
): Pick<MenuItem, "onSelect" | "several"> => ({ onSelect: () => run(m), several: each(run) });

/** A setting that selected items share, which a selection's menu shows as one item's does. */
export const shared = (row: MenuItem): MenuItem => ({
  ...row,
  several: () => ({ items: row.items }),
});

/** An item's rows as they run on several: each by its `several`, and a submenu while any of its rows has one. */
export const forSeveral = (rows: MenuItem[], batch: Batch): MenuItem[] => {
  const out: MenuItem[] = [];
  // What opens a group passes to the group's first row that stays.
  let lead: Pick<MenuItem, "divider" | "section"> = {};
  for (const row of rows) {
    if (row.divider || row.section) lead = { divider: row.divider, section: row.section };
    const items = row.items && forSeveral(row.items, batch);
    if (!row.several && !items?.length) continue;
    out.push({
      ...row,
      items: items?.length ? items : undefined,
      ...row.several?.(batch),
      ...lead,
    });
    lead = {};
  }
  return out;
};

/** A setting's submenu of choices, which stays open as one is picked, its row hinting the choice. */
export const choice = <T>(
  label: string,
  icon: JSX.Element,
  options: { label: string; value: T; disabled?: boolean; section?: string; icon?: JSX.Element }[],
  current: T,
  set: (value: T) => void,
): MenuItem => ({
  label,
  icon,
  hint: options.find((o) => o.value === current)?.label,
  items: options.map((o) => ({
    section: o.section,
    label: o.label,
    icon: o.icon,
    checked: o.value === current,
    disabled: o.disabled,
    keepOpen: true,
    onSelect: () => set(o.value),
  })),
});

/**
 * A row's submenu, if it has one; a row without one runs its `onOpen` as it shows. Reading `items`
 * may build the submenu's icons, which `onSettled` can't own, so a memo of the row's reads them.
 */
export const useSubmenu = (item: () => MenuItem) => {
  const items = createMemo(() => item().items);
  onSettled(() => void (items() || item().onOpen?.()));
  return items;
};

/** What a list shows until it is read, in one item's menu and a selection's. */
export const LOADING = shared({ label: "Loading…", disabled: true });

/** What tells a menu's rows apart: callers rebuild them on each update. */
export const rowKey = (m: MenuItem) => `${m.section ?? ""}\n${m.label}`;

/** Each row by its section and the name it keeps, whichever row of the section opens it. */
const byPlace = (rows: MenuItem[]) => {
  const places = new Map<string, MenuItem>();
  let section = "";
  for (const m of rows) {
    if (m.section || m.divider) section = m.section ?? "";
    let place = `${section}\n${keyOf(m)}`;
    while (places.has(place)) place += "\n";
    places.set(place, m);
  }
  return places;
};

/**
 * A menu's rows, which hold still but for the one named by `held`, whose submenu is open: rows
 * arriving or going (suggestions being written) would move it from under the pointer, which closes
 * it. While `still`, as an open submenu is, each row goes on showing its own changes, but none
 * arrives, goes or moves until it next opens, once it has filled in (no greyed Loading… is left).
 *
 * They are held as last drawn. Rows rebuilt while a fetch holds the screen back are dropped
 * before their icons are drawn, and showing those would leave blank icons that fill the menu.
 */
export const useHeldRows = (
  items: () => MenuItem[],
  held: () => string | undefined,
  still: () => boolean = () => false,
) => {
  let drawn: MenuItem[] | undefined;
  const rows = createMemo(() => {
    const open = held(),
      hold = still();
    const all = items();
    if (!drawn) return all;
    if (open) {
      const now = all.find((m) => rowKey(m) === open);
      return drawn.map((m) => (now && rowKey(m) === open ? now : m));
    }
    if (!hold || !drawn.length || drawn.some(status)) return all;
    const now = byPlace(all);
    return [...byPlace(drawn)].map(([place, was]) => {
      const m = now.get(place);
      return m ? led(m, was) : was;
    });
  });
  createEffect(rows, (now) => void (drawn = now));
  return rows;
};

/** What a menu copies, each row named by what it is: a Copy submenu, or a lone row that says Copy itself. */
export const copyMenu = (rows: MenuItem[], icon: JSX.Element): MenuItem =>
  rows.length === 1
    ? { ...rows[0]!, label: `Copy ${rows[0]!.label}` }
    : { label: "Copy", icon, items: rows };

/** Whether a row opens a submenu, without building its rows. */
const opens = (row: object) => {
  const items = Object.getOwnPropertyDescriptor(row, "items");
  return !!(items?.get ?? items?.value);
};

type Lead = Pick<MenuItem, "divider" | "section">;
/** A row opening its section as `lead` says, copied without building its submenu's rows. */
const led = <T extends Lead>(row: T, { divider, section }: Lead): T =>
  !row.divider === !divider && row.section === section
    ? row
    : Object.defineProperties({} as T, {
        ...Object.getOwnPropertyDescriptors(row),
        divider: { value: divider, enumerable: true },
        section: { value: section, enumerable: true },
      });
/** Reordered rows of one section, whose first opens it as `lead` says. */
const reled = <T extends Lead>(rows: T[], lead: Lead): T[] =>
  rows.map((row, i) => led(row, i ? {} : lead));

/** Rows that start a group of their own, after a divider. */
export const group = (items: MenuItem[]): MenuItem[] =>
  items.map((x, i) => (i ? x : led(x, { divider: true, section: x.section })));

/** What a row sorts by: its `slot` where its words change as it is used, else its label or name. */
const keyOf = (x: { label?: string; name?: string; slot?: string }) =>
  x.slot ?? x.label ?? x.name ?? "";
/** A greyed line that says something rather than does it, such as Loading…. */
const status = (x: { disabled?: boolean; onSelect?: unknown }) =>
  !!x.disabled && !x.onSelect && !opens(x);

/**
 * A–Z by label or name, or by `slot` where the label changes as it is used, so its row never moves; a greyed status line, such as Loading…, stays last.
 */
export const byLabel = <
  T extends {
    label?: string;
    name?: string;
    slot?: string;
    disabled?: boolean;
    onSelect?: unknown;
    items?: unknown;
  },
>(
  list: T[],
) => [...list].sort((a, b) => Number(status(a)) - Number(status(b)) || collate(keyOf(a), keyOf(b)));

const isSelect = (row: MenuItem) => row.label === "Select";
// Dislike goes by Like's name, a place after it.
const RATINGS = ["Like", "Undo Like", "Dislike", "Undo Dislike"];
const rating = (row: MenuItem) => RATINGS.indexOf(row.label);
const ratedKey = (row: MenuItem) => (rating(row) < 0 ? keyOf(row) : "Like");

/**
 * One section in the order every menu keeps: Select, then rows that open more, then the rest, each
 * A–Z (`byLabel`) with Like above Dislike, and a status line last. Peers of which only some open
 * more (feeds, LoRAs, recipes) aren't folders: `foldersFirst` off keeps them in one A–Z list.
 */
export const menuSection = <T extends MenuItem>(
  rows: T[],
  { foldersFirst = true }: { foldersFirst?: boolean } = {},
): T[] => {
  const rank = (row: T) =>
    isSelect(row) ? 0 : status(row) ? 3 : foldersFirst && opens(row) ? 1 : 2;
  const { divider, section } = rows.find((r) => r.divider || r.section) ?? {};
  return reled(
    [...rows].sort(
      (a, b) => rank(a) - rank(b) || collate(ratedKey(a), ratedKey(b)) || rating(a) - rating(b),
    ),
    { divider, section },
  );
};

/** Where a red row goes: other actions, then what deletes something named, then Delete itself. */
const redRank = ({ label }: MenuItem) =>
  /^Delete…?$/.test(label) ? 2 : label.startsWith("Delete ") ? 1 : 0;

/**
 * What every menu and submenu applies to its rows as it shows them: Select first, and the red rows
 * together in one last section, A–Z with Delete at the very bottom. The other rows keep the order
 * and sections their menu gave them (`menuSection`), whichever row opened a section.
 */
export const normaliseMenu = (items: MenuItem[]): MenuItem[] => {
  const sections: MenuItem[][] = [];
  for (const m of items)
    if (m.divider || m.section || !sections.length) sections.push([m]);
    else sections.at(-1)!.push(m);
  const kept = sections.flatMap((list) =>
    reled(
      list.filter((m) => !m.danger && !isSelect(m)),
      list[0]!,
    ),
  );
  const select = items.filter((m) => isSelect(m) && !m.danger);
  const rest = [...select, ...kept];
  const red = items
    .filter((m) => m.danger)
    .sort((a, b) => redRank(a) - redRank(b) || collate(keyOf(a), keyOf(b)));
  return [
    // Nothing is above the first row to divide it from.
    ...rest.map((m, i) => (i ? m : led(m, { section: m.section }))),
    ...reled(red, { divider: rest.length > 0 }),
  ];
};

/** How long an image or video model takes, as the server classes it (capability.SpeedOf), by name. */
export const SPEEDS: Record<string, string> = { fast: "Fast", quality: "Quality" };
/** A model as lists head it: by class and family, which is Cloud for the cloud's. */
type Headed = { name: string; family: string; caps?: { speed?: string } };
/** The heading a model lists under: its class and family (`Fast · Krea 2`), Cloud, or its family alone where it has no class (text and audio). */
export const headingOf = (m: Pick<Headed, "caps" | "family">) => {
  const speed = SPEEDS[m.caps?.speed ?? ""];
  return speed && m.family !== "Cloud" ? [speed, m.family].filter(Boolean).join(" · ") : m.family;
};

const CLASSES = Object.values(SPEEDS);
/** Where a heading goes: its class, then a class alone, families, Other and Cloud. */
const rank = (heading: string) => {
  const [head, family = ""] = heading.split(" · ");
  const at = CLASSES.indexOf(head!);
  const name = at < 0 ? heading : family;
  const last = ["Other", "Cloud"].indexOf(name);
  return (at < 0 ? CLASSES.length : at) * 4 + (name ? last + 2 : 0);
};
/** Fast's families A–Z then its Other, Quality's the same, families with no class A–Z, then Other and Cloud, as every model picker lists its headings. */
export const familyOrder = (a: string, b: string) => rank(a) - rank(b) || collate(a, b);

/** Models A–Z under their headings (`headingOf`), even a lone one, as every model picker lists them. */
export const byHeading = <T extends Headed, R extends object>(
  list: T[],
  item: (x: T) => R,
): (R & { section?: string })[] => {
  const sorted = [...list].sort(
    (a, b) => familyOrder(headingOf(a), headingOf(b)) || collate(a.name, b.name),
  );
  return sorted.map((x, i) => ({
    ...item(x),
    section: i && headingOf(x) === headingOf(sorted[i - 1]!) ? undefined : headingOf(x),
  }));
};
