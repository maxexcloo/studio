import { expect, test } from "vitest";

import { elapsed } from "../../../lib/format.ts";
import { averages, benchmarkResult, benchmarkScore } from "./measures.ts";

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
  const sample = {
    kind: "chat",
    model: "a",
    outputTokens: 0,
    promptTokens: 0,
    samples: 3,
  };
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

test("media results read in seconds and memory, scored out of 10", () => {
  const result = {
    id: 1,
    metrics: { hostGib: 2.57, loadSeconds: 3.9, seconds: 3.9, vramGib: 19.22 },
    model: "a",
    provider: "radiance" as const,
    ranAt: 0,
    score: 8.25,
    suite: "mediabench" as const,
    tasks: { Anatomy: 8.3, Realism: 7.3 },
  };
  expect(benchmarkScore(result)).toBe("8.3/10");
  expect(benchmarkResult(result)).toMatch(
    /^Warm\u00a03.9\u00a0s · Load\u00a03.9\u00a0s · VRAM\u00a019.2\u00a0GiB · Host\u00a02.6\u00a0GiB · Anatomy\u00a08.3 · Realism\u00a07.3 · /,
  );
});
