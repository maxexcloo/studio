import { expect, test } from "vitest";

import { redLast } from "./menu-items";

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
