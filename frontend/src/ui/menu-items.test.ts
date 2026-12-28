import { expect, test } from "vitest";

import type { StoreMedia } from "../api/types.gen";
import { each, forSeveral, onEach, redLast, shared } from "./menu-items";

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
