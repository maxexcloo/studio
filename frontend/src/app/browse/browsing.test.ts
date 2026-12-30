import { createRoot, createSignal, flush } from "solid-js";
import { expect, test, vi } from "vitest";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});

const { useObservedPages } = await import("../../queries/client/observed");
const { useOpened } = await import("./browsing");

test("a browser asks for its listing once, as it was opened rather than as it was left", async () => {
  const [kind, setKind] = createSignal("any");
  const asked: string[] = [];
  const dispose = createRoot((dispose) => {
    const opened = useOpened(() => void setKind("lora"));
    const list = useObservedPages(() => {
      const initialKind = kind();
      return {
        queryKey: ["opened", initialKind],
        queryFn: () => {
          asked.push(initialKind);
          return Promise.resolve({ items: [] });
        },
        initialPageParam: "",
        getNextPageParam: () => undefined,
        enabled: opened(),
      };
    });
    void list;
    return dispose;
  });
  flush();
  await vi.waitFor(() => expect(asked).toEqual(["lora"]));
  dispose();
});
