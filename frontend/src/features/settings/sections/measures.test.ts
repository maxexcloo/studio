import { expect, test } from "vitest";

import { averages, benchmarkResult, elapsed } from "./measures.ts";

test("times read in the unit that suits them", () => {
  expect([4, 999.7, 12_400, 99_960, 210_000].map(elapsed)).toEqual([
    "4 ms",
    "1.0 s",
    "12.4 s",
    "1.7 min",
    "3.5 min",
  ]);
});

test("unmeasured values are left out", () => {
  const sample = { kind: "chat", model: "a", outputTokens: 0, promptTokens: 0, samples: 3 };
  expect(
    averages({
      ...sample,
      decodeTps: 41.26,
      errorRate: 1 / 3,
      medianMs: 900,
      provider: "radiance",
    }),
  ).toBe("p50\u00a0900\u00a0ms · Decode\u00a041.3\u00a0tok/s · Errors\u00a033.3%");
});

test("quality tasks read best first", () => {
  expect(
    benchmarkResult({
      id: 1,
      metrics: {},
      model: "a",
      provider: "radiance",
      ranAt: 0,
      suite: "qualitybench",
      tasks: { BFCL: 89, GSM8K: 91.88, IFEval: 80.2 },
    }),
  ).toMatch(/^GSM8K\u00a091.9% · BFCL\u00a089.0% · IFEval\u00a080.2% · /);
});
