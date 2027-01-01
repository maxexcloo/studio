import { createMemo, createRenderEffect, createRoot, createSignal, DEV, flush } from "solid-js";
import { expect, test, vi } from "vitest";

import type { MenuItem } from "./menu";
import {
  type Batch,
  byHeading,
  each,
  familyOrder,
  forSeveral,
  group,
  headingOf,
  menuSection,
  normaliseMenu,
  onEach,
  shared,
  useHeldRows,
  useSubmenu,
  copyMenu,
} from "./menu-items";

type StoreMedia = Batch["items"][number];

const shape = (rows: MenuItem[]) => rows.map((r) => [r.label, r.section, !!r.divider]);
const labels = (rows: MenuItem[]) => rows.map((r) => r.label);
const red = (label: string, more: Partial<MenuItem> = {}): MenuItem => ({
  label,
  danger: true,
  ...more,
});

test("Every menu's red rows are one last section, and what opened a section still does", () => {
  const rows = normaliseMenu([
    { label: "Copy", section: "Share" },
    red("Revoke"),
    { label: "Update" },
    red("Discard", { divider: true }),
    { label: "Report" },
  ]);
  expect(shape(rows)).toEqual([
    ["Copy", "Share", false],
    ["Update", undefined, false],
    ["Report", undefined, true],
    ["Discard", undefined, true],
    ["Revoke", undefined, false],
  ]);
});

test("Delete is a menu's very last row, under what deletes something named and the other red rows", () => {
  const rows = normaliseMenu([
    red("Delete", { divider: true }),
    red("Delete Gallery"),
    { label: "Edit" },
    red("Revoke Link"),
    red("Remove From Radiance"),
  ]);
  expect(labels(rows)).toEqual([
    "Edit",
    "Remove From Radiance",
    "Revoke Link",
    "Delete Gallery",
    "Delete",
  ]);
  expect(rows.map((r) => !!r.divider)).toEqual([false, true, false, false, false]);
  expect(labels(normaliseMenu([red("Delete…"), red("Withdraw Failed…")]))).toEqual([
    "Withdraw Failed…",
    "Delete…",
  ]);
});

test("Red rows sort by their slot, and a menu of them alone has no divider", () => {
  const rows = normaliseMenu([
    red("Stop Waiting", { divider: true }),
    red("Zap", { slot: "Stop" }),
  ]);
  expect(shape(rows)).toEqual([
    ["Zap", undefined, false],
    ["Stop Waiting", undefined, false],
  ]);
});

test("Select is every menu's first row, wherever it was given", () => {
  const rows = normaliseMenu([
    { label: "Open" },
    { label: "Like", divider: true },
    { label: "Select", divider: true },
    { label: "Select All" },
  ]);
  expect(shape(rows)).toEqual([
    ["Select", undefined, false],
    ["Open", undefined, false],
    ["Like", undefined, true],
    ["Select All", undefined, true],
  ]);
});

test("A menu already in order keeps its rows and their order as given", () => {
  const rows: MenuItem[] = [
    { label: "Select" },
    { label: "Run Again", divider: true },
    { label: "Like" },
    red("Delete", { divider: true }),
  ];
  const again = normaliseMenu(rows);
  expect(again.every((r, i) => r === rows[i])).toBe(true);
  expect(normaliseMenu([])).toEqual([]);
});

test("Ordering a menu never builds a submenu's rows", () => {
  const items = vi.fn(() => [{ label: "Model" }]);
  const lazy = (label: string, more: Partial<MenuItem> = {}): MenuItem =>
    Object.defineProperty({ label, ...more }, "items", { get: items, enumerable: true });
  const rows = normaliseMenu([
    red("Delete", { divider: true }),
    ...menuSection([{ label: "Animate" }, lazy("Upscale", { disabled: true }), lazy("Edit")]),
  ]);
  const grouped = group([lazy("Recreate")]);
  expect(labels(rows)).toEqual(["Edit", "Upscale", "Animate", "Delete"]);
  expect(items).not.toHaveBeenCalled();
  expect([rows[0]!.items, grouped[0]!.items, grouped[0]!.divider]).toEqual([
    [{ label: "Model" }],
    [{ label: "Model" }],
    true,
  ]);
});

test("A section goes Select, what opens more, then the rest, each A–Z, with a status line last", () => {
  const rows = menuSection([
    { label: "Loading…", disabled: true, divider: true },
    { label: "Undo Dislike" },
    { label: "Zoom" },
    { label: "Withdraw Approval", slot: "Approve Still" },
    { label: "Speed", items: [] },
    { label: "Like" },
    { label: "Model", items: [] },
    { label: "Select" },
    { label: "Copy", disabled: true, onSelect: () => {} },
  ]);
  expect(labels(rows)).toEqual([
    "Select",
    "Model",
    "Speed",
    "Withdraw Approval",
    "Copy",
    "Like",
    "Undo Dislike",
    "Zoom",
    "Loading…",
  ]);
  // Whichever row leads now opens the section.
  expect(rows.map((r) => !!r.divider)).toEqual([true, ...Array(8).fill(false)]);
});

test("Peers of which some open more stay in one A–Z list", () => {
  const rows = [{ label: "Wash" }, { label: "Ink", items: [] }, { label: "Film" }];
  expect(labels(menuSection(rows, { foldersFirst: false }))).toEqual(["Film", "Ink", "Wash"]);
  expect(labels(menuSection(rows))).toEqual(["Ink", "Film", "Wash"]);
});

test("Models list under Fast's families, Quality's, the families of those with no class, then Cloud, A–Z within each", () => {
  const rows = byHeading(
    [
      { name: "Paid", family: "Cloud" },
      { name: "Voice", family: "Other" },
      { name: "Slow B", family: "Flux", caps: { speed: "quality" } },
      { name: "Words", family: "Qwen" },
      { name: "Quick", family: "Wan", caps: { speed: "fast" } },
      { name: "Slow A", family: "Wan", caps: { speed: "quality" } },
    ],
    (m) => ({ label: m.name }),
  );
  expect(rows.map((r) => [r.label, r.section])).toEqual([
    ["Quick", "Fast · Wan"],
    ["Slow B", "Quality · Flux"],
    ["Slow A", "Quality · Wan"],
    ["Words", "Qwen"],
    ["Voice", "Other"],
    ["Paid", "Cloud"],
  ]);
});

test("Headings go by class, then family with Other last, then Cloud", () => {
  const sorted = [
    "Fast",
    "Fast · Krea 2",
    "Fast · Qwen-Image 2.1",
    "Fast · Other",
    "Quality",
    "Quality · MiniMax H3",
    "Quality · Other",
    "Flux",
    "Wan",
    "Other",
    "Cloud",
  ];
  expect(sorted.toReversed().sort(familyOrder)).toEqual(sorted);
  expect(headingOf({ family: "", caps: { speed: "fast" } })).toBe("Fast");
  expect(headingOf({ family: "Cloud", caps: { speed: "fast" } })).toBe("Cloud");
});

test("A selection's menu keeps only the rows that say how they run on several items", () => {
  const items = [1, 2, 3].map((id) => ({ id, prompt: id > 1 ? "a heron" : "" }) as StoreMedia);
  const ran: number[] = [];
  let left: number[] | undefined;
  const batch = { items, done: (failed: number[]) => (left = failed) };
  const run = (m: StoreMedia) => ran.push(m.id);
  const rows = forSeveral(
    [
      shared({ label: "Model", items: [{ label: "Automatic", checked: true }] }),
      { label: "Check Prompt First", section: "Templates", toggle: true },
      // Named much as a row for one item is, which says nothing of whether it runs.
      { label: "Custom Looks", items: [{ label: "Noir", ...onEach(items[0]!, run) }] },
      { label: "Custom…", onSelect: () => ran.push(0) },
      { label: "Continue in Iterate", divider: true, onSelect: () => ran.push(0) },
      { label: "Run Again", several: each(run, (m) => !!m.prompt) },
      { label: "Similar", items: [{ label: "Choose…" }] },
      { label: "Same Seed", several: each(run, () => false) },
    ],
    batch,
  );
  expect(rows.map((r) => [r.label, r.section, !!r.divider, !!r.disabled])).toEqual([
    ["Model", undefined, false, false],
    ["Custom Looks", "Templates", false, false],
    ["Run Again", undefined, true, false],
    ["Same Seed", undefined, false, true],
  ]);
  expect(rows[0]!.items).toHaveLength(1);
  rows[1]!.items![0]!.onSelect!();
  expect(ran.splice(0)).toEqual([1, 2, 3]);
  rows[2]!.onSelect!();
  expect(ran).toEqual([2, 3]);
  expect(left).toEqual([]);
});

test("A row's submenu may build its icons as the row shows", () => {
  // Only Solid's development build refuses a primitive made where nothing can own it.
  expect(DEV).toBeTruthy();
  const opened: string[] = [];
  const onOpen = () => void opened.push(label());
  const [label, setLabel] = createSignal("Low");
  // An icon is a component, which makes primitives of its own as the getter runs.
  const animate = (): MenuItem => ({
    label: "Animate",
    onOpen,
    get items() {
      const icon = createMemo(label);
      return [
        {
          get label() {
            return icon();
          },
        },
      ];
    },
  });
  const { dispose, submenu } = createRoot((dispose) => {
    // Each row is a computation's child, as in a menu's list.
    const row = createMemo(() => useSubmenu(animate));
    return { dispose, submenu: () => row()() };
  });
  flush();
  expect(submenu()?.map((r) => r.label)).toEqual(["Low"]);
  setLabel("High");
  flush();
  expect(submenu()?.map((r) => r.label)).toEqual(["High"]);
  expect(opened).toEqual([]);
  dispose();
});

test("A row without a submenu runs its onOpen once as it shows", () => {
  let opened = 0;
  const share = (): MenuItem => ({ label: "Share", onOpen: () => void opened++ });
  const { dispose, row } = createRoot((dispose) => {
    const row = createMemo(() => useSubmenu(share));
    return { dispose, row };
  });
  flush();
  expect(row()()).toBeUndefined();
  expect(opened).toBe(1);
  dispose();
});

test("Several things to copy share a Copy submenu, and a lone one is a row that says Copy itself", () => {
  const rows = [{ label: "Chat Link" }, { label: "Public Link" }];
  expect(copyMenu(rows, "icon")).toEqual({ label: "Copy", icon: "icon", items: rows });
  expect(copyMenu(rows.slice(0, 1), "icon")).toEqual({ label: "Copy Chat Link" });
});

/** A menu of two rows, rebuilt by `change`; each row's icon is drawn as its own effect runs. */
const heldMenu = () => {
  const drawn = new Set<unknown>();
  let land = () => {};
  const [version, setVersion] = createSignal(0),
    [asked, setAsked] = createSignal(0),
    [held, setHeld] = createSignal<string>();
  let shown: MenuItem[] = [];
  const dispose = createRoot((dispose) => {
    const row = (label: string): MenuItem => {
      const icon = {} as HTMLElement;
      createRenderEffect(version, () => void drawn.add(icon));
      return { label, hint: String(version()), icon };
    };
    const fetched = createMemo(() => {
      const n = asked();
      return n ? new Promise<number>((resolve) => (land = () => resolve(n))) : n;
    });
    const all = createMemo(() => ["Character", "Download"].map(row));
    const rows = useHeldRows(all, () => held() && `\n${held()}`);
    createRenderEffect(fetched, () => {});
    createRenderEffect(rows, (now) => void (shown = now));
    return dispose;
  });
  flush();
  return {
    ask: () => setAsked((n) => n + 1),
    blank: () => shown.filter((r) => !drawn.has(r.icon)).map((r) => r.label),
    change: () => setVersion((n) => n + 1),
    dispose,
    hold: setHeld,
    land: async () => {
      land();
      await new Promise((resolve) => setTimeout(resolve));
      flush();
    },
    shown: () => shown.map((r) => `${r.label} ${r.hint}`),
  };
};

test("A menu's other rows hold still while one's submenu is open", () => {
  const menu = heldMenu();
  menu.hold("Character");
  menu.change();
  flush();
  expect(menu.shown()).toEqual(["Character 1", "Download 0"]);
  menu.hold(undefined);
  flush();
  expect(menu.shown()).toEqual(["Character 1", "Download 1"]);
  menu.dispose();
});

test("Rows rebuilt while a fetch is under way are not held with their icons undrawn", async () => {
  const menu = heldMenu();
  menu.ask();
  menu.change();
  flush();
  menu.change();
  flush();
  menu.hold("Character");
  menu.change();
  flush();
  await menu.land();
  expect(menu.blank()).toEqual([]);
  expect(menu.shown()[0]).toBe("Character 3");
  menu.dispose();
});

test("An open submenu's rows show their own changes, but none arrives, goes or moves", () => {
  const [items, setItems] = createSignal<MenuItem[]>([{ label: "Loading…", disabled: true }]);
  const create: MenuItem = { label: "New…", divider: true };
  const { dispose, rows } = createRoot((dispose) => ({
    dispose,
    rows: useHeldRows(
      items,
      () => undefined,
      () => true,
    ),
  }));
  const shown = (now: MenuItem[]) => {
    setItems(now);
    flush();
    return rows().map((r) => `${r.section ?? (r.divider ? "–" : "")} ${r.label} ${r.hint ?? ""}`);
  };
  flush();
  // It fills in first.
  const full = ["People Cal 1", " Dot 1", "– New… "];
  expect(
    shown([{ label: "Cal", section: "People", hint: "1" }, { label: "Dot", hint: "1" }, create]),
  ).toEqual(full);
  expect(
    shown([{ label: "Abe", section: "People", hint: "1" }, { label: "Cal", hint: "2" }, create]),
  ).toEqual(["People Cal 2", " Dot 1", "– New… "]);
  dispose();
});
