import { expect, test } from "vitest";

import { elapsed } from "../../../lib/values/format.ts";
import type { Stat } from "../../../ui/rows/stat-table.tsx";
import { averages, benchmarkResult } from "./measures.ts";

/** The figures with a value, as the table shows them. */
const read = (stats: readonly Stat[]) =>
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
    cachedTokens: 0,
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
  ).toEqual(["Runs 3", "Median 0.90", "Decode 41.3", "Failed 33.3"]);
  expect(
    read(
      averages({
        ...sample,
        errorRate: 0,
        provider: "radiance",
        reasons: ["default", "open"],
        retryRate: 0.125,
      }),
    ),
  ).toEqual(["Runs 3", "Second Try 12.5", "Chosen As Default, Already Open"]);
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
  ).toEqual(["GSM8K 91.9", "BFCL 89.0", "IFEval 80.2"]);
});

test("a benchmark graded by area shows what it wrote and an area with nothing right", () => {
  expect(
    read(
      benchmarkResult({
        id: 1,
        metrics: { efficiency: 9.82, outputTokens: 3072 },
        model: "a",
        modelName: "",
        provider: "radiance",
        ranAt: 0,
        score: 39.29,
        suite: "microbenchmark",
        tasks: { Coding: 78.57, Creative: 0 },
      }),
    ).slice(0, 5),
  ).toEqual(["Score 39.3", "Efficiency 9.8", "Output 3.1K", "Coding 78.6", "Creative 0.0"]);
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
    "Score 8.3",
    "Warm 3.9",
    "Load 3.9",
    "VRAM 19.2",
    "Host 2.6",
    "Anatomy 8.3",
    "Realism 7.3",
  ]);
});
