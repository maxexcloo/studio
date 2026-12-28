import { flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });

const {
  clearFilters,
  openSaved,
  openSearch,
  openSearchOf,
  searchHolds,
  searchToSave,
  setView,
  view,
} = await import("./civitai-options");

const open = (keys: string[]) => openSearchOf(keys.map((key) => ({ key })))?.key;
beforeEach(() => {
  openSaved({ tab: "models", within: "AllTime" });
  clearFilters();
  flush();
});

test("a saved search stays open under every kind, whichever it was saved from", () => {
  for (const key of ["q=moss", "tag=style&tagId=77", "tag=style", "q=moss&username=wren"]) {
    openSearch(key);
    for (const tab of ["images", "videos", "models"] as const) {
      setView({ tab });
      flush();
      expect(open(["q=fern", key])).toBe(key);
    }
  }
});

test("opening a search keeps the sort, time and filters on screen, but for those an old one holds", () => {
  const sorts = { ...view.sorts, images: { sort: "Newest", period: "Week" } };
  setView({ tab: "images", bases: ["Flux"], ratings: ["1"], sorts });
  flush();
  openSearch("q=moss&rating=2");
  flush();
  expect([view.tab, view.bases, view.ratings, view.sorts.images.sort]).toEqual([
    "images",
    ["Flux"],
    ["2"],
    "Newest",
  ]);
  expect(open(["q=moss", "q=moss&rating=2"])).toBe("q=moss&rating=2");
  // Its name covers the rating it holds, not the base model chosen over it.
  expect([searchHolds("q=moss&rating=2", "ratings"), searchHolds("q=moss", "bases")]).toEqual([
    true,
    false,
  ]);
});

test("a search to save holds its words or tag and no filter", () => {
  setView({ types: ["lora"], creator: "wren" });
  flush();
  expect(searchToSave()).toBeUndefined();
  setView({ q: "moss garden" });
  flush();
  expect(searchToSave()).toEqual({
    key: "q=moss+garden&username=wren",
    name: 'wren · "moss garden"',
  });
  // Models' own tag narrows nothing under Images.
  setView({ tab: "images", q: "", tag: "style" });
  flush();
  expect(searchToSave()).toBeUndefined();
});
