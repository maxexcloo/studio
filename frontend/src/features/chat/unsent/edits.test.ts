import { beforeEach, expect, test, vi } from "vitest";

const saved = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => saved.set(key, value),
});
vi.stubGlobal("window", { addEventListener: () => {} });
const heard: Record<string, (payload: object) => void> = {};
vi.mock("../../../queries/account/events", () => ({
  onEvent: (type: string, handle: (payload: object) => void) => void (heard[type] = handle),
}));
const read = vi.fn(async (_: string): Promise<unknown> => ({}));
vi.mock("../../../queries/client/client", () => ({ queryClient: { fetchQuery: read } }));
vi.mock("../conversation/cache", () => ({ chatQueries: { conversation: (id: string) => id } }));
/** As Chat loads, over what this browser has stored. */
const load = () => {
  vi.resetModules();
  return import("./edits");
};
beforeEach(() => saved.clear());

test("an edit's words stay by chat and message until sent, cancelled or deleted", async () => {
  const { forgetEdit, keepEdit, keptEdit } = await load();
  for (const message of [1, 2, 3]) keepEdit("a", message, `Words ${message}`);
  keepEdit("ab", 1, "Another chat's");
  expect(keptEdit("a", 1)).toBe("Words 1");
  expect(keptEdit("b", 1)).toBeUndefined();
  forgetEdit("a", 1);
  expect(keptEdit("a", 1)).toBeUndefined();
  heard["chat.messages.deleted"]!({ conversationId: "a", ids: [2] });
  expect([keptEdit("a", 2), keptEdit("a", 3)]).toEqual([undefined, "Words 3"]);
  heard["chat.conversation.deleted"]!({ id: "a" });
  expect([keptEdit("a", 3), keptEdit("ab", 1)]).toEqual([undefined, "Another chat's"]);
});

test("as Chat loads, words a month old go, and those of a chat deleted meanwhile", async () => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] });
  const before = await load();
  before.keepEdit("old", 1, "Left");
  vi.setSystemTime(31 * 24 * 60 * 60_000);
  before.keepEdit("gone", 1, "Deleted elsewhere");
  before.keepEdit("here", 1, "Typed");
  read.mockImplementation(async (id) => {
    const { StudioError } = await import("../../../api/client");
    if (id === "gone")
      throw new StudioError("GET /api/plugins/chat/conversations/{id}", 404, "Not found");
  });
  const { keptEdit } = await load();
  await vi.waitFor(() => expect(keptEdit("gone", 1)).toBeUndefined());
  expect([keptEdit("old", 1), keptEdit("here", 1)]).toEqual([undefined, "Typed"]);
  vi.useRealTimers();
});
