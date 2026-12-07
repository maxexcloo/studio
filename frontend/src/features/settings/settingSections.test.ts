import { describe, expect, test } from "vitest";

import { settingSections } from "./settingSections";

type Section = { label: string; admin?: boolean; group?: string };
const listed = (admin: boolean) =>
  Object.values<Section>(settingSections).filter((section) => admin || !section.admin);

describe("Settings sections", () => {
  test("run Personal then Administration, each A–Z, with Keyboard Shortcuts and About apart", () => {
    const sections = listed(true);
    const labels = (group: string) =>
      sections.filter((section) => section.group === group).map(({ label }) => label);
    expect(sections.map((section) => section.group ?? "apart")).toEqual([
      ...Array(4).fill("Personal"),
      ...Array(6).fill("Administration"),
      "apart",
      "apart",
    ]);
    for (const group of ["Personal", "Administration"])
      expect(labels(group)).toEqual(labels(group).toSorted((a, b) => a.localeCompare(b)));
    expect(sections.slice(-2).map(({ label }) => label)).toEqual(["Keyboard Shortcuts", "About"]);
  });

  test("leave only Personal and the apart sections to other accounts", () => {
    expect(listed(false).map(({ label }) => label)).toEqual([
      "Account",
      "Appearance",
      "Preferences",
      "Taste",
      "Keyboard Shortcuts",
      "About",
    ]);
  });
});
