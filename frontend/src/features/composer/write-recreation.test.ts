import { expect, test, vi } from "vitest";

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

test("a prompt already written is brought back without asking again", async () => {
  const written = { mediaId: 4, model: "krea", prompt: "a leaf" };
  const fetched = vi.fn(async () => Response.json(written));
  vi.stubGlobal("fetch", fetched);
  expect(await recreation(4, "krea")).toEqual(written);
  expect(await recreation(4, "krea")).toEqual(written);
  expect(fetched).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});
