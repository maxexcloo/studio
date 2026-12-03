import { dataDir } from "../persistence/data-dir.ts";
import { readRuntimeDocument, writeRuntimeDocument } from "../persistence/runtime.ts";
import { logWarning } from "../runtime/crash-log.ts";
import { type TimingRun, addRun, estimateRun, isWarm, timingKey } from "./generation-timing.ts";
import { type UpscaleSample, addUpscale, estimateUpscale } from "./upscale-timing.ts";

type TimingHistory = {
  runs: TimingRun[];
  radianceRuns: TimingRun[];
  upscales: UpscaleSample[];
};
type GenerationOptions = NonNullable<Parameters<typeof estimateRun>[2]> & { radiance?: boolean };
type RunEntry = Parameters<typeof addRun>[1] & { radiance?: boolean };

/**
 * How long things take on this machine, kept only for Studio's own
 * estimates. Nothing here leaves the data folder.
 */
let timings: TimingHistory | null = null;

function load() {
  if (timings) return timings;
  const raw = readRuntimeDocument(dataDir, "timings") as Partial<TimingHistory> | undefined;
  timings = {
    runs: Array.isArray(raw?.runs) ? raw.runs : [],
    radianceRuns: Array.isArray(raw?.radianceRuns) ? raw.radianceRuns : [],
    upscales: Array.isArray(raw?.upscales) ? raw.upscales : [],
  };
  return timings;
}

function save(label: string) {
  try {
    writeRuntimeDocument(dataDir, "timings", timings);
  } catch (error) {
    logWarning(
      `Could not save ${label} timing: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** What a generation of `body` should take here; see estimateRun. `warm` overrides the guess. */
export function generationEstimate(
  body: Parameters<typeof estimateRun>[1],
  { radiance = false, ...options }: GenerationOptions = {},
) {
  const current = load();
  return estimateRun(radiance ? current.radianceRuns : current.runs, body, options);
}

/** Whether a run of `body` starting now likely finds its model loaded. */
export function generationWarm(body: Parameters<typeof timingKey>[0], now = Date.now()) {
  return isWarm(load().runs, timingKey(body), now);
}

/** Moves earlier runs to new history keys (`{old: new}`), as when per-backend profiles become one; returns how many moved. */
export function renameTimingKeys(keys: Record<string, string>) {
  const current = load();
  let moved = 0;
  const runs = current.runs.map((run) => {
    if (!Object.hasOwn(keys, run.key)) return run;
    moved += 1;
    return { ...run, key: keys[run.key] };
  });
  if (!moved) return 0;
  timings = { ...current, runs };
  save("generation");
  return moved;
}

export function recordGeneration({ radiance = false, ...entry }: RunEntry) {
  const current = load();
  const key = radiance ? "radianceRuns" : "runs";
  const runs = addRun(current[key], entry);
  if (runs === current[key]) return;
  timings = { ...current, [key]: runs };
  save("generation");
}

/** What a SeedVR2 upscale should take here; see estimateUpscale. */
export function upscaleEstimate(params: Parameters<typeof estimateUpscale>[1]) {
  return estimateUpscale(load().upscales, params);
}

/** A finished upscale, from the gallery's arrow or inside a run. */
export function recordUpscale(entry: Parameters<typeof addUpscale>[1]) {
  const current = load();
  const upscales = addUpscale(current.upscales, entry);
  if (upscales === current.upscales) return;
  timings = { ...current, upscales };
  save("upscale");
}
