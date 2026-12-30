import { afterAll, expect, test, vi } from "vitest";

vi.resetModules();
// Test files share their modules, so the next one must not load these mocks.
afterAll(() => void vi.resetModules());
vi.mock("../buttons/button", () => ({}));
vi.mock("../marks/icon", () => ({}));
vi.mock("./menu", () => ({}));

const { sortGroups } = await import("./sort-menu");

const pair = (value: string, ...order: [string, string]) => [{ value, label: value, order }];
const shuffle = [{ value: "shuffle", label: "Shuffle" }];
const heads = (groups: ReturnType<typeof sortGroups>) =>
  groups.map((g) => g[0]!.order?.[0] ?? g[0]!.label);

test("a Sort menu leads with the usual sort's group, the rest A–Z and Shuffle last", () => {
  const groups = [
    shuffle,
    pair("title", "Title A–Z", "Title Z–A"),
    pair("size", "Largest First", "Smallest First"),
    [],
    pair("made", "Newest First", "Oldest First"),
  ];
  expect(heads(sortGroups(groups, "made"))).toEqual([
    "Newest First",
    "Largest First",
    "Title A–Z",
    "Shuffle",
  ]);
  expect(heads(sortGroups(groups))).toEqual([
    "Largest First",
    "Newest First",
    "Title A–Z",
    "Shuffle",
  ]);
});
