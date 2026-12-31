import type {
  BenchmarkEntry,
  PluginTraffic,
  StoreBenchmark,
  StoreModelPerformance,
  StoreModelReason,
} from "../../../api/types.gen.ts";
import { bytes, dateTime, elapsed, whole } from "../../../lib/values/format.ts";
import type { Stat } from "../../../ui/rows/stat-table.tsx";

/** "1,240", or nothing for a zero or unmeasured count, which tables leave out. */
export const wholeOver = (n: number | undefined) => (n ? whole(n) : undefined);
const compact = new Intl.NumberFormat("en-AU", {
  maximumFractionDigits: 1,
  notation: "compact",
});
/** A figure to the digits its size needs: "0.08", "12.4", "1,240". */
const figure = (n: number) =>
  n < 1 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : whole(Math.round(n));

/** A column's figure, the number it sorts by and its unit, or no value where it wasn't measured. */
const shown = (
  label: string,
  value: number | undefined,
  unit?: string,
  format: (value: number) => string = figure,
): Stat => {
  // A figure that would read as zero says nothing.
  const text = value ? format(value) : "";
  return Number(text) === 0 ? [label, undefined, undefined, unit] : [label, text, value, unit];
};
const seconds = (label: string, ms: number | undefined) =>
  shown(label, ms === undefined ? undefined : ms / 1000, "s");
const share = (label: string, of: number | undefined) =>
  shown(label, of === undefined ? undefined : of * 100, "%", tenth);
const tenth = (n: number) => n.toFixed(1);

/** The text jobs Studio records a model's requests under, beside the queue's kinds. */
export const JOBS: Record<string, string> = {
  "ask-change": "Edit",
  avoid: "Avoid",
  benchmark: "Benchmark",
  brief: "Brief",
  caption: "Caption",
  character: "Character",
  "character-check": "Character Check",
  "chat-plan": "Chat Plan",
  "chat-prompts": "Chat Prompts",
  describe: "Describe",
  "dream-proposal": "Dream Proposal",
  "dream-review": "Dream Review",
  dream: "Dream",
  "enhance-batch": "Enhance Batch",
  fix: "Fix",
  "gallery-title": "Gallery Title",
  guide: "Guide",
  ideas: "Ideas",
  "ideas-digest": "Ideas Digest",
  "ideas-prompt": "Ideas Prompt",
  inspect: "Inspect",
  "library-fill": "LoRA Details",
  loras: "LoRAs",
  more: "More Like This",
  motion: "Motion",
  negative: "Negative",
  "next-messages": "Next Messages",
  "next-steps": "Next Steps",
  quality: "Quality",
  recreate: "Recreate",
  rewrite: "Enhance",
  "run-name": "Run Name",
  storyboard: "Storyboard",
  style: "Style",
  suggest: "Suggest",
  summary: "Summary",
  "taste-ideas": "Taste Ideas",
  "taste-themes": "Taste Themes",
  "taste-tidy": "Taste Tidy",
  "template-pick": "Template Pick",
  title: "Chat Title",
  vary: "Vary",
};

/** Why a text call's model was chosen, as Administration reads it. */
const REASONS: Record<StoreModelReason, string> = {
  account: "Own Default",
  away: "Background Text",
  default: "Default",
  dream: "Dream's Model",
  fallback: "Preset's Fallback",
  idle: "Idle",
  named: "Named",
  open: "Already Open",
  ready: "Best Ready",
  refused: "After a Refusal",
  uncensored: "Uncensored Version",
  vision: "Reads Images",
};

/** What Studio measured of one model's requests; Slow is the time 95% of them finished within. */
export const averages = (m: StoreModelPerformance): Stat[] => [
  shown("Runs", m.samples, undefined, whole),
  seconds("Median", m.medianMs),
  seconds("Slow", m.p95Ms),
  seconds("First Token", m.ttftMs),
  seconds("First Answer", m.firstAnswerMs),
  shown("Decode", m.decodeTps, "tok/s"),
  shown("Prefill", m.prefillTps, "tok/s"),
  seconds("Load", m.loadMs),
  share("Failed", m.errorRate),
  share("Second Try", m.retryRate),
  shown("Input", m.promptTokens, "tokens", compact.format),
  shown("Cached", m.cachedTokens, "tokens", compact.format),
  ["Chosen As", m.reasons?.map((r) => REASONS[r]).join(", ")],
];

export const traffic = (t: PluginTraffic): Stat[] => [
  shown("Requests", t.requests, undefined, whole),
  seconds("Average", t.latencyMs),
  seconds("First Token", t.ttftMs),
  shown("Decode", t.decodeTps, "tok/s"),
  share("Failed", t.errorRate),
  shown("Input", t.inputTokens, "tokens", compact.format),
  shown("Cached", t.cachedTokens, "tokens", compact.format),
  shown("Output", t.outputTokens, "tokens", compact.format),
  shown("Cost", t.costUsd, "US$", (n) => n.toFixed(2)),
];

export const fleetTimes = (f: {
  loadSeconds?: number;
  parkSeconds?: number;
  restoreSeconds?: number;
  decodeTps?: number;
  prefillTps?: number;
}): Stat[] => [
  shown("Load", f.loadSeconds, "s"),
  shown("Park", f.parkSeconds, "s"),
  shown("Restore", f.restoreSeconds, "s"),
  shown("Decode", f.decodeTps, "tok/s"),
  shown("Prefill", f.prefillTps, "tok/s"),
];

export const gib = (n: number) => `${n.toFixed(1)} GiB`;

/**
 * A benchmark's own figures: its score, answer length, speeds, memory, then tasks or criteria, best first, and the
 * run. MediaBench scores out of 10, the rest in percent.
 */
export const benchmarkResult = (b: StoreBenchmark): Stat[] => [
  shown("Score", b.score, b.suite === "mediabench" ? "of 10" : "%", tenth),
  shown("Efficiency", b.metrics.efficiency, undefined, tenth),
  shown("Output", b.metrics.outputTokens, "tokens", compact.format),
  shown("Warm", b.metrics.seconds, "s"),
  shown("Per Second", b.metrics.perSecond, "s"),
  shown("Load", b.metrics.loadSeconds, "s"),
  shown("VRAM", b.metrics.vramGib, "GiB", tenth),
  shown("Host", b.metrics.hostGib, "GiB", tenth),
  shown("Median", b.metrics.decodeMedian, "tok/s"),
  shown("Average", b.metrics.decodeAverage, "tok/s"),
  shown("Prefill", b.metrics.prefill, "tok/s"),
  seconds("First Token", b.metrics.ttftMs),
  ...Object.entries(b.tasks ?? {})
    .sort(([, a], [, z]) => z - a)
    // Nothing right is a result too.
    .map(([task, score]): Stat => [task, tenth(score), score]),
  ["Version", b.version],
  ["Ran", dateTime(b.ranAt), b.ranAt],
];

/** What a media test measured: the load it caused, its run and the size of what it made. */
export const benchmarkRun = (r: BenchmarkEntry): Stat[] => [
  ["Load", r.loadSeconds ? elapsed(r.loadSeconds * 1000) : undefined],
  ["Run", r.seconds ? elapsed(r.seconds * 1000) : undefined],
  ["Size", r.bytes ? bytes(r.bytes) : undefined],
];
