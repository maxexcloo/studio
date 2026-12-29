import { expect, test } from "vitest";

import type { LibraryTemplate } from "../../api/types.gen";
import { forSeveral } from "../../ui/menu-items";
import { looseTemplates, suits, templateGroups, toggled } from "./template-menu";

const template = (name: string, more: Partial<LibraryTemplate> = {}) =>
  ({ id: name, name, ...more }) as LibraryTemplate;

// Safari before 17.4 has no Map.groupBy; templates must still list there.
test("templates list in a submenu per folder without Map.groupBy", () => {
  const groupBy = Map.groupBy;
  // @ts-expect-error: an older engine's Map
  delete Map.groupBy;
  try {
    const items = templateGroups(
      [
        template("Secret", { group: "People" }),
        template("Push In", { group: "Camera" }),
        template("Arc Around", { group: "Camera" }),
      ],
      () => ({}),
    );
    expect(items.map((i) => i.label)).toEqual(["Camera", "People"]);
    expect(items[0]!.items?.map((i) => i.label)).toEqual(["Arc Around", "Push In"]);
  } finally {
    Map.groupBy = groupBy;
  }
});

// A–Z alone would put Action & Story first and Surprise Me last.
test("templates in no folder lead the menu, above the folders", () => {
  const styles = [
    template("Chase", { group: "Action & Story", description: "After something getting away." }),
    template("Surprise Me", { description: "Somewhere you wouldn't expect." }),
    template("Push In", { group: "Camera" }),
    template("Best Fit", { description: "Follows the picture's own mood." }),
    template("Loose", { uncensored: true }),
  ];
  expect(looseTemplates(styles).map((s) => s.name)).toEqual(["Best Fit", "Surprise Me"]);
  const pressed: string[] = [];
  const rows = templateGroups(styles, (s) => ({ onSelect: () => pressed.push(s.id) }));
  expect(rows.map((r) => [r.label, r.section, r.divider, r.items?.length])).toEqual([
    ["Best Fit", undefined, undefined, undefined],
    ["Surprise Me", undefined, undefined, undefined],
    ["Action & Story", undefined, undefined, 1],
    ["Camera", undefined, undefined, 1],
    ["Uncensored", undefined, undefined, 1],
  ]);
  expect(rows[0]!.description).toBe("Follows the picture's own mood.");
  rows[0]!.onSelect?.();
  rows[1]!.onSelect?.();
  expect(pressed).toEqual(["Best Fit", "Surprise Me"]);
});

test("a folder's row runs its Pick for Me on one or several, and its arrow opens the rest", () => {
  const ran: string[] = [];
  const press = (s: LibraryTemplate) => ({
    onSelect: () => ran.push(s.id),
    several: ({ items }: { items: unknown[] }) => ({
      onSelect: () => ran.push(`${s.id} ×${items.length}`),
    }),
  });
  const rows = templateGroups(
    [
      template("Chase", { group: "Action & Story" }),
      template("Pick for Me", { group: "Action & Story", pick: true, description: "Suits it." }),
      template("Remove Clutter", { group: "Fix" }),
      template("Best Fit"),
    ],
    press,
  );
  const shape = (list: typeof rows) =>
    list.map((r) => [r.label, r.description, !!r.split, r.items?.map((i) => i.label)]);
  const want = [
    ["Best Fit", "", false, undefined],
    ["Action & Story", "Suits it.", true, ["Chase"]],
    // Without a Pick for Me a folder only opens.
    ["Fix", undefined, false, ["Remove Clutter"]],
  ];
  expect(shape(rows)).toEqual(want);
  expect(rows[2]!.onSelect).toBeUndefined();
  rows[1]!.onSelect!();

  const several = forSeveral(rows, { items: [{}, {}] as never, done: () => {} });
  expect(shape(several)).toEqual(want);
  several[1]!.onSelect!();
  several[1]!.items![0]!.onSelect!();
  expect(ran).toEqual(["Pick for Me", "Pick for Me ×2", "Chase ×2"]);
});

test("a template marked uncensored lists only under Uncensored, with a folder or without", () => {
  const items = templateGroups(
    [
      template("Marked", { group: "Style", uncensored: true }),
      template("Loose", { uncensored: true }),
      template("Plain", { group: "Style" }),
    ],
    () => ({}),
  );
  expect(items.map((i) => [i.label, i.items?.map((s) => s.label)])).toEqual([
    ["Style", ["Plain"]],
    ["Uncensored", ["Loose", "Marked"]],
  ]);
});

test("ticking a modifier unticks the one it opposes, and one needing sound needs a model with it", () => {
  const quick = template("quick", { needs: "cuts", opposes: "take" });
  const take = template("take"),
    all = [quick, take, template("music")];
  expect(toggled(["take", "music"], quick, all)).toEqual(["music", "quick"]);
  expect(toggled(["music", "quick"], quick, all)).toEqual(["music"]);
  // Only one of the two says so, and either way they never join.
  expect(toggled(["quick", "music"], take, all)).toEqual(["music", "take"]);
  expect(suits(quick, { kind: "video", audio: true })).toBe(false);
  expect(suits(quick, { kind: "video", cuts: true })).toBe(true);
  expect(suits(template("music", { needs: "sound" }), { kind: "video" })).toBe(false);
});
