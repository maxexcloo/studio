import { afterAll, expect, test, vi } from "vitest";

import type { LibraryEntry } from "../../../api/types.gen";

const copy = vi.fn();
vi.resetModules();
// Test files share their modules, so the next one must not load these mocks.
afterAll(() => void vi.resetModules());
vi.mock("@solidjs/router", () => ({ useNavigate: () => () => {} }));
vi.mock("@tanstack/solid-query", () => ({}));
vi.mock("../../../app/record-editor", () => ({}));
vi.mock("../../../ui/notices/clipboard", () => ({ copy }));
vi.mock("../../../ui/notices/undo", () => ({}));
vi.mock("../../../queries/library", () => ({
  wordsOf: (d: { triggers?: string[] }) => d.triggers ?? [],
}));
vi.mock("../list/queries", () => ({ useMarkReviewed: () => ({}) }));
vi.mock("./queries", () => ({ useDeleteItem: () => ({}), useSaveItem: () => ({}) }));
vi.mock("../../../ui/dialogs/dialogs", () => ({}));
vi.mock("../../../ui/marks/icon", () => ({ Icon: () => null }));
vi.mock("../../composer/draft/library-record", () => ({
  usable: (e: LibraryEntry) => e.kind === "loras",
  useLoraInComposer: () => () => {},
}));
vi.mock("../../items/send/share", () => ({}));
vi.mock("./editor", () => ({}));
vi.mock("./import-records", () => ({}));
vi.mock("../list/review", () => ({ unreviewed: () => false, waiting: () => true }));

const { useRecordMenu } = await import("./menu");
const { sectionsOf } = await import("../../../ui/menus/menu-rows.fixture");

const record = (kind: string, data = {}): LibraryEntry => ({
  id: "ink",
  kind,
  name: "Ink",
  description: "",
  data,
  uncensored: false,
  version: 2,
});

test("a LoRA's menu goes by what it does, where it leads, copying and Delete, each A–Z", () => {
  const items = useRecordMenu()(record("loras", { triggers: ["ink", "wash"] }), {
    settings: [{ label: "Like" }],
    actions: [{ label: "Test…" }, { label: "Fill Details…" }],
    places: [{ label: "Show in Gallery" }, { label: "Open Source Page" }],
  });
  expect(sectionsOf(items)).toEqual([
    ["Like"],
    ["Edit", "Fill Details…", "Mark Reviewed", "Test…", "Use in Composer"],
    ["Open Source Page", "Show in Gallery", "Versions…"],
    ["Copy: ID, Trigger Words", "Download"],
    ["Delete"],
  ]);
  const [id, words] = items.find((m) => m.label === "Copy")!.items!;
  id!.onSelect!();
  expect(copy).toHaveBeenLastCalledWith("ink");
  words!.onSelect!();
  expect(copy).toHaveBeenLastCalledWith("ink, wash");
});

test("a record with only its ID to copy has a lone Copy ID", () => {
  const menu = useRecordMenu();
  expect(sectionsOf(menu(record("loras")))[2]).toEqual(["Copy ID", "Download"]);
  expect(sectionsOf(menu(record("styles", { triggers: ["ink"] })))[2]).toEqual([
    "Copy ID",
    "Download",
    "Duplicate…",
  ]);
});

test("a kind's own rows keep a section above Delete, which its red ones join", () => {
  const items = useRecordMenu()(record("models"), {
    own: [{ label: "Load" }, { label: "Remove From Radiance", danger: true, divider: true }],
  });
  expect(sectionsOf(items).slice(-2)).toEqual([["Load"], ["Remove From Radiance", "Delete"]]);
});
