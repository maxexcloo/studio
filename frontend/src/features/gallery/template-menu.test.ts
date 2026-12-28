import { expect, test } from "vitest";

import type { LibraryTemplate } from "../../api/types.gen";
import { suits, templateGroups, toggled } from "./template-menu";

const template = (name: string, more: Partial<LibraryTemplate> = {}) =>
  ({ id: name, name, ...more }) as LibraryTemplate;

// Safari before 17.4 has no Map.groupBy; templates must still list there.
test("templates list in a submenu per folder, Pick for Me first, without Map.groupBy", () => {
  const groupBy = Map.groupBy;
  // @ts-expect-error: an older engine's Map
  delete Map.groupBy;
  try {
    const items = templateGroups(
      [
        template("Secret", { group: "People" }),
        template("Push In", { group: "Camera" }),
        template("Pick for Me", { group: "Camera", pick: true }),
        template("Arc Around", { group: "Camera" }),
      ],
      () => ({}),
    );
    expect(items.map((i) => i.label)).toEqual(["Camera", "People"]);
    expect(items[0]!.items?.map((i) => i.label)).toEqual(["Pick for Me", "Arc Around", "Push In"]);
  } finally {
    Map.groupBy = groupBy;
  }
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
  expect(toggled(["take", "music"], quick)).toEqual(["music", "quick"]);
  expect(toggled(["music", "quick"], quick)).toEqual(["music"]);
  expect(suits(quick, { kind: "video", audio: true })).toBe(false);
  expect(suits(quick, { kind: "video", cuts: true })).toBe(true);
  expect(suits(template("music", { needs: "sound" }), { kind: "video" })).toBe(false);
});
