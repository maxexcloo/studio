import { expect, test } from "vitest";

import { elapsed } from "../../../lib/format.ts";
import { averages, benchmarkResult } from "./measures.ts";

/** The figures with a value, as the table shows them. */
const read = (stats: readonly (readonly [string, string | undefined])[]) =>
  stats.filter(([, value]) => value).map(([label, value]) => `${label} ${value}`);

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
    modelName: "",
    outputTokens: 0,
    promptTokens: 0,
    samples: 3,
  };
  expect(
    read(
      averages({
        ...sample,
        decodeTps: 41.26,
        errorRate: 1 / 3,
        medianMs: 900,
        provider: "radiance",
      }),
    ),
  ).toEqual(["Runs 3", "p50 900 ms", "Decode 41.3 tok/s", "Errors 33.3%"]);
});

test("quality tasks read best first", () => {
  expect(
    read(
      benchmarkResult({
        id: 1,
        metrics: {},
        model: "a",
        modelName: "",
        provider: "radiance",
        ranAt: 0,
        suite: "qualitybench",
        tasks: { BFCL: 89, GSM8K: 91.88, IFEval: 80.2 },
      }),
    ).slice(0, 3),
  ).toEqual(["GSM8K 91.9%", "BFCL 89.0%", "IFEval 80.2%"]);
});

test("media results read in seconds and memory, scored out of 10", () => {
  const result = {
    id: 1,
    metrics: { hostGib: 2.57, loadSeconds: 3.9, seconds: 3.9, vramGib: 19.22 },
    model: "a",
    modelName: "",
    provider: "radiance" as const,
    ranAt: 0,
    score: 8.25,
    suite: "mediabench" as const,
    tasks: { Anatomy: 8.3, Realism: 7.3 },
  };
  expect(read(benchmarkResult(result)).slice(0, 7)).toEqual([
    "Score 8.3/10",
    "Warm 3.9 s",
    "Load 3.9 s",
    "VRAM 19.2 GiB",
    "Host 2.6 GiB",
    "Anatomy 8.3",
    "Realism 7.3",
  ]);
});
