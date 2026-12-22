import type {
  BenchmarkEntry,
  PluginTraffic,
  StoreBenchmark,
  StoreModelPerformance,
} from "../../../api/types.gen.ts";
import { bytes, dateTime, elapsed } from "../../../lib/format.ts";

const rate = (tps: number) => `${tps < 100 ? tps.toFixed(1) : Math.round(tps)} tok/s`;
const percent = (share: number) => `${Number((share * 100).toFixed(1))}%`;
const compact = new Intl.NumberFormat("en-AU", {
  maximumFractionDigits: 1,
  notation: "compact",
});

/** A label and its value, or nothing where it wasn't measured. */
const shown = (label: string, value: number | undefined, format: (value: number) => string) =>
  value ? `${label} ${format(value)}` : undefined;
/** Figures on one wrapping line, each kept whole. */
const line = (parts: (string | undefined)[]) =>
  parts
    .filter((part) => !!part)
    .map((part) => part!.replaceAll(" ", "\u00a0"))
    .join(" · ");

/** What Studio measured of one model's requests, unmeasured values left out. */
export const averages = (m: StoreModelPerformance) =>
  line([
    shown("Average", m.averageMs, elapsed),
    shown("p50", m.medianMs, elapsed),
    shown("p95", m.p95Ms, elapsed),
    shown("First token", m.ttftMs, elapsed),
    shown("Decode", m.decodeTps, rate),
    shown("Prefill", m.prefillTps, rate),
    shown("Load", m.loadMs, elapsed),
    shown("Errors", m.errorRate, percent),
  ]);

export const traffic = (t: PluginTraffic) =>
  line([
    shown("Average", t.latencyMs, elapsed),
    shown("First token", t.ttftMs, elapsed),
    shown("Decode", t.decodeTps, rate),
    shown("Errors", t.errorRate, percent),
    shown("Input", t.inputTokens, (n) => compact.format(n)),
    shown("Cached", t.cachedTokens, (n) => compact.format(n)),
    shown("Output", t.outputTokens, (n) => compact.format(n)),
    shown("Cost", t.costUsd, (n) => `US$${n.toFixed(2)}`),
  ]);

export const fleetTimes = (f: {
  loadSeconds?: number;
  parkSeconds?: number;
  restoreSeconds?: number;
  decodeTps?: number;
  prefillTps?: number;
}) =>
  line([
    shown("Load", f.loadSeconds, (s) => elapsed(s * 1000)),
    shown("Park", f.parkSeconds, (s) => elapsed(s * 1000)),
    shown("Restore", f.restoreSeconds, (s) => elapsed(s * 1000)),
    shown("Decode", f.decodeTps, rate),
    shown("Prefill", f.prefillTps, rate),
  ]);

/** MediaBench scores out of 10, the rest in percent. */
const scored = (b: StoreBenchmark, score: number) =>
  `${score.toFixed(1)}${b.suite === "mediabench" ? "" : "%"}`;

export const benchmarkScore = (b: StoreBenchmark) =>
  b.score === undefined ? "" : `${scored(b, b.score)}${b.suite === "mediabench" ? "/10" : ""}`;

const seconds = (s: number) => elapsed(s * 1000);
export const gib = (n: number) => `${n.toFixed(1)} GiB`;

/** A benchmark's own figures: speeds, memory, then tasks or criteria, best first, and the run. */
export const benchmarkResult = (b: StoreBenchmark) =>
  line([
    shown("Warm", b.metrics.seconds, seconds),
    shown("Per second", b.metrics.perSecond, seconds),
    shown("Load", b.metrics.loadSeconds, seconds),
    shown("VRAM", b.metrics.vramGib, gib),
    shown("Host", b.metrics.hostGib, gib),
    shown("Median", b.metrics.decodeMedian, rate),
    shown("Average", b.metrics.decodeAverage, rate),
    shown("p01", b.metrics.decodeP01, rate),
    shown("p99", b.metrics.decodeP99, rate),
    shown("Prefill", b.metrics.prefill, rate),
    shown("First token", b.metrics.ttftMs, elapsed),
    ...Object.entries(b.tasks ?? {})
      .sort(([, a], [, z]) => z - a)
      .map(([task, score]) => `${task} ${scored(b, score)}`),
    b.version && `Version ${b.version}`,
    dateTime(b.ranAt),
  ]);

/** What a media test measured: the load it caused, its run and the size of what it made. */
export const benchmarkRun = (r: BenchmarkEntry) =>
  line([
    shown("Load", r.loadSeconds, seconds),
    shown("Run", r.seconds, seconds),
    shown("Size", r.bytes, bytes),
  ]);
