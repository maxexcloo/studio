import { flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

import type { StoreView } from "../../../api/types.gen";

vi.mock("../../items/facts/stands-for", () => ({}));
const saved = new Map<string, string>();
vi.stubGlobal("window", globalThis);
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("document", {
  addEventListener: () => {},
  documentElement: { toggleAttribute: () => {} },
});
vi.stubGlobal("history", { state: null });
vi.stubGlobal("localStorage", {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
});
vi.stubGlobal("location", { pathname: "/images" });
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {} }));
vi.stubGlobal("navigator", { platform: "", userAgent: "" });

const s = await import("../../../app/gallery/gallery-state");
const { clearFilters } = await import("./defaults");
const { listFilter, openView } = await import("./filters");
const go = () => {};
const jump = { day: "2026-12-01", from: 1, until: 2 };
const chat = { origin: ["chat"], ref: "c1" };
/** Runs each step and applies what it wrote, as separate presses do. */
const steps = (...all: (() => void)[]) => {
  for (const step of all) {
    step();
    flush();
  }
};

beforeEach(() => {
  location.pathname = "/images";
  steps(
    () => s.setTransient("image", {}),
    () => s.choose("image", { view: "review" }),
    () => clearFilters("image"),
    () => s.showAll("image"),
  );
});

const links: [string, () => void, object][] = [
  ["Similar", () => s.showSimilar("image", [7], "A Fox"), { similar: ["7"] }],
  [
    "a chat's results",
    () => s.narrow("image", { thread: chat }),
    { origin: ["chat"], "origin-ref": "c1" },
  ],
  [
    "a chat's link",
    () => s.narrowFromLink("image", "?origin=chat&origin-ref=c1", () => true),
    { origin: ["chat"], "origin-ref": "c1" },
  ],
  ["a model", () => s.showFacet(go, "image", "model", "moss"), { model: ["moss"] }],
  ["a tag", () => s.showFiltered(go, "image", { q: "weir" }), { q: "weir" }],
  [
    "a saved view",
    () =>
      openView("image", {
        id: "v",
        count: 0,
        name: "Ink",
        filters: { kind: "image", loras: ["ink"] },
      } as StoreView),
    { lora: ["ink"] },
  ],
];
test.each(links)(
  "%s lists the same from a filtered, a scrubbed and a Review gallery",
  (_, open, list) => {
    const only = { kind: "image", sort: "newest", ...list };
    steps(() => s.choose("image", { model: ["old"], rating: "star" }), open);
    expect(listFilter("image")).toEqual(only);
    steps(() => s.setTransient("image", { jump }), open);
    expect(listFilter("image")).toEqual(only);
    steps(
      () => s.setTransient("image", {}),
      () => s.choose("image", { view: "review" }),
      () => s.choose("image", { viewed: "", family: ["krea"] }),
      open,
    );
    expect(listFilter("image")).toEqual(only);
    // Review keeps its own filters.
    steps(() => s.choose("image", { view: "review" }));
    expect(s.choices("image")).toMatchObject({ viewed: "", family: ["krea"], model: [] });
  },
);

test("leaving a model's results puts the gallery back, unless its filters were changed there", () => {
  const before = { view: "liked", family: ["krea"], q: "weir" };
  const follow = () => s.showFacet(go, "image", "model", "moss");
  steps(
    () => s.choose("image", { view: "liked" }),
    () => s.choose("image", { family: ["krea"], q: "weir" }),
  );
  for (const path of ["/images/5", "/images"]) {
    location.pathname = path;
    steps(follow);
    expect(s.choices("image")).toMatchObject({ view: "all", family: [], model: ["moss"], q: "" });
    steps(() => s.unnarrow("image"));
    expect(s.choices("image")).toMatchObject({ ...before, model: [] });
  }
  steps(follow, () => s.choose("image", { sort: "oldest" }));
  expect(s.narrowedWithEntry("image")).toBe(true);
  steps(() => s.choose("image", { family: ["noct"] }));
  expect(s.narrowedWithEntry("image")).toBe(false);
  expect(s.choices("image")).toMatchObject({ view: "all", family: ["noct"], model: ["moss"] });
});

test("Review These deals what a collection, search and filters list, and leaving puts both back", () => {
  steps(
    () => s.choose("image", { view: "collection:c1", sort: "oldest" }),
    () => s.choose("image", { q: "weir ", model: ["moss"] }),
    () => s.reviewListed("image", "Weirs"),
  );
  expect(listFilter("image")).toEqual({
    kind: "image",
    sort: "newest",
    collection: "c1",
    q: "weir",
    model: ["moss"],
    review: "pending",
    verdict: "neutral",
    viewed: "false",
  });
  expect(s.transient("image").within?.title).toBe("Weirs");
  steps(() => s.unnarrow("image"));
  expect(s.choices("image")).toMatchObject({ view: "collection:c1", q: "weir ", model: ["moss"] });
  steps(() => s.choose("image", { view: "review" }));
  expect(s.choices("image")).toMatchObject({ model: [], viewed: "unviewed", rating: "neutral" });
});

test("Review These keeps a view's origin and a run it was narrowed to", () => {
  steps(
    () => s.choose("image", { view: "dream" }),
    () => s.reviewListed("image", "Dream"),
  );
  expect(listFilter("image")).toMatchObject({ origin: ["dream"], review: "pending" });
  steps(
    () => s.unnarrow("image"),
    () => s.narrow("image", { thread: chat }),
    () => s.choose("image", { family: ["krea"] }),
    () => s.reviewListed("image", ""),
  );
  expect(listFilter("image")).toMatchObject({
    origin: ["chat"],
    "origin-ref": "c1",
    family: ["krea"],
    review: "pending",
  });
});

test("Discards list one kind or both through the gallery's search and filters", () => {
  steps(() => s.choose("discards", { view: "all" }));
  expect(listFilter("discards")).toEqual({ discards: "1", sort: "newest" });
  steps(
    () => s.choose("discards", { view: "video" }),
    () => s.choose("discards", { q: "weir", model: ["moss"] }),
  );
  expect(listFilter("discards")).toEqual({
    discards: "1",
    kind: "video",
    sort: "newest",
    q: "weir",
    model: ["moss"],
  });
});

test("Only Shuffle stands alone in the gallery's Sort, whichever sorts apply", () => {
  const groups = (...without: string[]) =>
    s.sortsWhere((sort) => !without.includes(sort)).map((g) => g.map((o) => o.value));
  const time = ["newest", "oldest"];
  expect(groups()).toEqual([time, ["best", "starred"], ["shuffle"]]);
  expect(groups("best")).toEqual([[...time, "starred"], ["shuffle"]]);
  expect(groups("starred")).toEqual([[...time, "best"], ["shuffle"]]);
  expect(groups("best", "starred")).toEqual([time, ["shuffle"]]);
});

test("Videos remembers which output it lists, and a link's narrowing shows all it holds meanwhile", () => {
  const kind = () => listFilter("video").kind;
  steps(() => s.showAll("video"));
  expect(kind()).toBe("video,audio");
  steps(() => s.choose("video", { output: "video" }));
  expect(kind()).toBe("video");
  steps(() => s.choose("video", { view: "liked" }));
  expect(kind()).toBe("video");
  // A chat's results may be audio.
  steps(() => s.narrowFromLink("video", "?origin=chat&origin-ref=c1", () => true));
  expect(listFilter("video")).toMatchObject({ kind: "video,audio", "origin-ref": "c1" });
  steps(() => s.unnarrow("video"));
  expect(kind()).toBe("video");
  steps(() => s.narrowFromLink("video", "?output=audio&ids=4", () => true));
  expect(kind()).toBe("audio");
  // Removing its chip goes back to the choice remembered, with nothing left behind.
  steps(() => s.setTransient("video", { ...s.transient("video"), ids: undefined }));
  expect(kind()).toBe("video");
  expect(s.transient("video")).toEqual({});
  steps(() => s.narrowFromLink("video", "?output=audio", () => true));
  expect(kind()).toBe("audio");
  // Review deals videos alone.
  steps(
    () => s.choose("video", { output: "" }),
    () => s.choose("video", { view: "review" }),
  );
  expect(kind()).toBe("video");
  steps(() => s.showAll("video"));
  expect(kind()).toBe("video,audio");
});

test("a filter changed by hand keeps what a link listed", () => {
  steps(
    () => s.showAll("video", { output: "video" }),
    () => s.showFacet(go, "video", "model", "moss"),
    () => s.choose("video", { model: ["fern"] }),
  );
  expect(s.narrowedWithEntry("video")).toBe(false);
  expect(listFilter("video")).toMatchObject({ kind: "video,audio", model: ["fern"] });
});
