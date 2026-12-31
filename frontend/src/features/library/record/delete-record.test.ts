import { afterAll, expect, test, vi } from "vitest";

vi.mock("../../../queries/account/events", () => ({ connection: () => "live", onEvent: () => {} }));
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("window", globalThis);
afterAll(() => void vi.unstubAllGlobals());

const { createRoot, flush } = await import("solid-js");
const { within } = await import("../../../queries/client/within.fixture");
const { notice, toast } = await import("../../../ui/notices/toast");
const { useDeleteItem } = await import("./queries");

test("deleting a LoRA whose file stays says so", async () => {
  const { remove, dispose } = createRoot((dispose) => ({ remove: within(useDeleteItem), dispose }));
  flush();
  const said = async (answer: { warning?: string }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(answer)),
    );
    await remove.mutate({ kind: "loras", id: "harbour", version: 1 });
    flush();
    return notice()?.message;
  };
  toast.dismiss(notice()?.id ?? "");
  expect(await said({})).toBeUndefined();
  expect(await said({ warning: "Its file is still there" })).toBe("Its file is still there");
  dispose();
});
