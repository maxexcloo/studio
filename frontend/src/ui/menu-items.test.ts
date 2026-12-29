import { createMemo, createRoot, createSignal, DEV, flush } from "solid-js";
import { expect, test } from "vitest";

import type { StoreMedia } from "../api/types.gen";
import type { MenuItem } from "./menu";
import {
  byHeading,
  each,
  familyOrder,
  forSeveral,
  headingOf,
  onEach,
  redLast,
  shared,
  useSubmenu,
  copyMenu,
} from "./menu-items";

test("A section's red rows go to its foot, and what opened the section still does", () => {
  const rows = redLast([
    { label: "Copy", section: "Share" },
    { label: "Revoke", danger: true },
    { label: "Update" },
    { label: "Discard", danger: true, divider: true },
    { label: "Report" },
  ]);
  expect(rows.map((r) => [r.label, r.section, !!r.divider])).toEqual([
    ["Copy", "Share", false],
    ["Update", undefined, false],
    ["Revoke", undefined, false],
    ["Report", undefined, true],
    ["Discard", undefined, false],
  ]);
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
