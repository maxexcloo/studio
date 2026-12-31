import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { answering, read } = await import("../../../queries/client/sent.fixture");
const { within } = await import("../../../queries/client/within.fixture");
const { createRoot } = await import("solid-js");
const { useTags } = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const filter = () => ({ kind: "image", model: ["gum"] }) as const;

test("tags are searched by name within what the gallery shows", async () => {
  const found = [{ count: 2, value: "ink & wash" }];
  const { data, requests } = await read(() => useTags(filter as never, () => "ink &"), found);
  expect(requests).toEqual([["GET /api/gallery/tags?kind=image&model=gum&search=ink+%26"]]);
  expect(data).toEqual(found);
});

test("tags aren't asked for until something is typed", async () => {
  const requests = answering();
  createRoot((dispose) => {
    within(() => useTags(filter as never, () => ""));
    dispose();
  });
  await new Promise((resolve) => setTimeout(resolve));
  expect(requests).toEqual([]);
});
