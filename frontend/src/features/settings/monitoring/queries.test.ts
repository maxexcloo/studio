import { afterEach, expect, test, vi } from "vitest";

import { settingsKeys } from "../../../data/cache/settings";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { queryClient } = await import("../../../queries/client/client");
const { sent } = await import("../../../queries/client/sent.fixture");
const { useRadianceAction } = await import("../../../queries/library/library");
const monitoring = await import("./queries");

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

test("stopping, retrying or clearing jobs names them, and shows the jobs left", async () => {
  for (const action of ["stop", "retry", "clear"] as const) {
    const change = { action, ids: [3, 4] };
    expect(await sent(monitoring.useAdminJobAction, change, [{ id: 5 }])).toEqual([
      ["POST /api/admin/jobs", change],
    ]);
    expect(queryClient.getQueryData(settingsKeys.jobs)).toEqual([{ id: 5 }]);
    queryClient.clear();
  }
});

test("a paused model resumes alone, and shows those still paused", async () => {
  expect(await sent(monitoring.useResumeModel, "gum", [{ model: "wattle" }])).toEqual([
    ["DELETE /api/admin/paused-models", { model: "gum" }],
  ]);
  expect(queryClient.getQueryData(settingsKeys.pausedModels)).toEqual([{ model: "wattle" }]);
});

test("a service pauses and resumes", async () => {
  for (const action of ["pause", "resume"] as const)
    expect(await sent(monitoring.useServiceAction, { action, service: "images" })).toEqual([
      [`POST /api/admin/services/images/${action}`],
    ]);
});

test("a model loads, parks, unloads and pins by its name", async () => {
  for (const action of ["load", "park", "unload", "pin", "unpin"] as const)
    expect(await sent(useRadianceAction, { action, name: "gum/tree" })).toEqual([
      [`POST /api/library/radiance/models/gum%2Ftree/${action}`],
    ]);
});

test("a benchmark runs, stops, and its result is deleted by its own ID", async () => {
  const run = { model: "gum", quick: true };
  expect(await sent(monitoring.useRunBenchmark, run)).toEqual([
    ["POST /api/admin/benchmarks/run", run],
  ]);
  expect(await sent(monitoring.useStopBenchmark, undefined)).toEqual([
    ["DELETE /api/admin/benchmarks/run"],
  ]);
  expect(await sent(monitoring.useDeleteBenchmark, 7)).toEqual([
    ["DELETE /api/admin/benchmarks/7"],
  ]);
});
