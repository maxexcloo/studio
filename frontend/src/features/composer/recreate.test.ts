import { flush } from "solid-js";
import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 });

const { draft, recreate } = await import("./draft");

test("Recreate in Composer brings back a transparent background", () => {
  const picture = { id: 1, kind: "image", model: "m", prompt: "a leaf" };
  recreate({ ...picture, settings: { background: "transparent" } } as never);
  flush();
  expect(draft().transparent).toBe(true);
  recreate({ ...picture, settings: {} } as never);
  flush();
  expect(draft().transparent).toBe(false);
});
