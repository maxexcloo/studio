import { afterAll, expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("location", { pathname: "/", search: "", hash: "", href: "http://studio.test/" });
vi.stubGlobal("history", { state: null });
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });

const { recreation } = await import("./write-recreation");
const { assistantQueries } = await import("../../../data/prompts/assistant");
const { queryClient } = await import("../../../queries/client/client");
afterAll(() => void vi.unstubAllGlobals());

test("a prompt already written is brought back without asking again", async () => {
  const written = { mediaId: 4, model: "krea", prompt: "a leaf" };
  const fetched = vi.fn(async () => Response.json(written));
  vi.stubGlobal("fetch", fetched);
  expect(await recreation(4, "krea")).toEqual(written);
  expect(await recreation(4, "krea")).toEqual(written);
  expect(fetched).toHaveBeenCalledTimes(1);
});

test("a wait that is stopped leaves nothing watching for the answer", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ status: "writing" }));
  const stopped = new AbortController();
  void recreation(5, "krea", stopped.signal);
  const { queryKey } = assistantQueries.recreation(5, "krea");
  const watching = () => queryClient.getQueryCache().find({ queryKey })!.getObserversCount();
  await vi.waitFor(() => expect(watching()).toBe(1));
  stopped.abort();
  expect(watching()).toBe(0);
});
