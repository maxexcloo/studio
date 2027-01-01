import { createRoot } from "solid-js";
import { expect, test, vi } from "vitest";

vi.stubGlobal("document", { documentElement: { toggleAttribute() {} } });
vi.stubGlobal("matchMedia", () => ({ addEventListener() {}, matches: false }));
const { createReorder } = await import("./reorder");

test("an arrow moves its row one place and leaves the listed order alone", () => {
  const ids = ["a", "b", "c"];
  const drops: unknown[] = [];
  createRoot((dispose) => {
    const reorder = createReorder(
      () => ids,
      () => true,
      (order, id) => drops.push([order, id]),
    );
    reorder.step(1, 0);
    reorder.step(1, 2);
    dispose();
  });
  expect(drops).toEqual([
    [["b", "a", "c"], "b"],
    [["a", "c", "b"], "b"],
  ]);
  expect(ids).toEqual(["a", "b", "c"]);
});
