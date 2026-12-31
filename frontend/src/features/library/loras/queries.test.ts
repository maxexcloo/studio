import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { read, sent } = await import("../../../queries/client/sent.fixture");
const loras = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

test("a LoRA's details are read for the model it would run with", async () => {
  const info = { managed: true, offered: true };
  const { data, requests } = await read(
    () =>
      loras.useLoraInfo(
        () => "ink/wash",
        () => "gum",
      ),
    info,
  );
  expect(requests).toEqual([["GET /api/library/loras/info?id=ink%2Fwash&model=gum"]]);
  expect(data).toEqual(info);
});

test("filling in a LoRA's details asks for that LoRA and hands them back unsaved", async () => {
  expect(await sent(loras.useFillLora, "ink/wash", { id: "ink/wash" })).toEqual([
    ["POST /api/library/fill/loras/ink/wash"],
  ]);
});
