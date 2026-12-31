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
const { queryClient } = await import("../../../queries/client/client");
const { within } = await import("../../../queries/client/within.fixture");
const { default: civitai } = await import("../../civitai/events");
const { useCheckingUpdates, useCheckUpdates } = await import("./queries");

const settle = () => new Promise((resolve) => setTimeout(resolve));

test("a check for updates is under way from its press until Studio says it is done", async () => {
  await createRoot(async (dispose) => {
    const checking = within(useCheckingUpdates),
      check = within(useCheckUpdates);
    await settle();
    flush();
    expect(checking()).toBe(false);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 202 }));
    await check.mutate();
    flush();
    expect(checking()).toBe(true);
    civitai.events["civitai.updates.checked"]({}, queryClient);
    await settle();
    flush();
    expect(checking()).toBe(false);
    // One Studio refuses never began.
    vi.stubGlobal("fetch", async () => Response.json({ error: "No" }, { status: 403 }));
    await check.mutate().catch(() => {});
    flush();
    expect(checking()).toBe(false);
    dispose();
  });
});
