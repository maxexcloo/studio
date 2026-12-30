import { afterAll, expect, test, vi } from "vitest";

import type { Hideable, Offer } from "./offer";

vi.resetModules();
// Test files share their modules, so the next one must not load these mocks.
afterAll(() => void vi.resetModules());
vi.mock("../../ui/marks/icon", () => ({ DISLIKE: [], Icon: () => null, LIKE: [] }));
vi.mock("../../ui/menus/menu", () => ({ newTab: () => [{ label: "Open in New Tab" }] }));
vi.mock("./hides", () => ({}));

const { menuOf, moreRows } = await import("./offer");
const { sectionsOf } = await import("../../ui/menus/menu-rows.fixture");

const run = () => {};
const act = (label: string, slot?: string) => ({ label, slot, icon: [], run });
const offer = (more: Partial<Offer> = {}): Offer => ({
  source: "reddit",
  first: [act("Recreate"), act("Edit")],
  liked: false,
  like: run,
  collections: [],
  follows: [{ name: "r/pics", following: false, toggle: run }],
  hides: [
    { role: "item", name: "Post", hidden: false },
    { role: "place", name: "r/pics", hidden: false },
  ] as Hideable[],
  usePrompt: run,
  project: [{ label: "Add to Dream Project", items: [] }],
  character: { label: "New Character…", slot: "Character" },
  iterate: { label: "Continue in Iterate" },
  save: { saved: false, toggle: run },
  imports: [act("Import")],
  goTo: [{ label: "Open on Reddit" }, { label: "More from r/pics" }],
  href: "/browse",
  ...more,
});
const keeping = (more?: Partial<Offer>) => sectionsOf(menuOf(offer(more), { onSelect: run }))[3];

test("a browsed tile's menu has Select first and each section's submenus above its rows", () => {
  expect(sectionsOf(menuOf(offer(), { onSelect: run }))).toEqual([
    ["Select", "Open in New Tab"],
    ["Edit", "Recreate", "Use Prompt"],
    ["Like", "Dislike"],
    [
      "Add to Collection: ",
      "Add to Dream Project: ",
      "New Character…",
      "Continue in Iterate",
      "Import",
      "Save Model",
    ],
    ["Follow r/pics", "Hide r/pics", "More from r/pics"],
    ["Open on Reddit"],
  ]);
});

test("a browsed item's rows keep their places as their words change", () => {
  const rows = keeping({
    save: { saved: true, toggle: run },
    imports: [act("Show in Gallery", "Import")],
  });
  expect(rows!.slice(-2)).toEqual(["Show in Gallery", "Unsave Model"]);
  const hidden = moreRows(
    offer({
      follows: [{ name: "r/pics", following: true, toggle: run }],
      hides: [{ role: "place", name: "r/pics", hidden: true }] as Hideable[],
    }),
  );
  expect(sectionsOf(hidden)[1]).toEqual(["Unfollow r/pics", "Show r/pics", "More from r/pics"]);
});

test("Import opening its choices joins the submenus above", () => {
  const rows = keeping({
    feeds: [],
    character: { label: "Character", items: [] },
    imports: [act("Import"), act("Import All")],
  });
  expect(rows).toEqual([
    "Add Subreddit to Feed: ",
    "Add to Collection: ",
    "Add to Dream Project: ",
    "Character: ",
    "Import: Import, Import All",
    "Continue in Iterate",
    "Save Model",
  ]);
});
