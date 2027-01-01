// Which benchmarks a model takes, and the one it waits for or runs.
import type { BenchmarkEntry, HttpapiModelEntry, StoreSuite } from "../../../api/types.gen.ts";

type Run = Pick<BenchmarkEntry, "model" | "status" | "suite">;

export const underWay = (r: Pick<Run, "status">) => r.status === "queued" || r.status === "running";

/** Whether a benchmark runs on a model, which must be one of Radiance's of the kind it tests. */
export const takes = (
  m: { id: string; capabilities: Pick<HttpapiModelEntry["capabilities"], "kind"> },
  suite: StoreSuite,
) => {
  if (m.id.startsWith("cloud/")) return false;
  const { kind } = m.capabilities;
  return suite === "media" || suite === "mediabench"
    ? kind === "image" || kind === "video"
    : kind === "chat";
};

/** A model's run under way, of one benchmark or any: the one running before those waiting. */
export const runOf = <R extends Run>(runs: readonly R[], model: string, suite?: StoreSuite) => {
  const own = runs.filter((r) => underWay(r) && r.model === model && (!suite || r.suite === suite));
  return own.find((r) => r.status === "running") ?? own[0];
};
