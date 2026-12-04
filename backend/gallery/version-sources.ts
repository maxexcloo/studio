import { isVersion, resultInput } from "../../shared/versions.ts";

type VersionRun = Parameters<typeof isVersion>[0] & { parentJobId?: string };
type VersionSource = {
  parent?: Parameters<typeof isVersion>[1];
  source?: Parameters<typeof resultInput>[0];
};

/**
 * What a run's gallery results keep of the result it was made from, so they stay its versions once
 * the run leaves the queue: that result (`parentItemId`), the run it came
 * from when the run joined that run's session, and `derived` when it changed too much to be one of its
 * versions (`isVersion`, against the parent run or else the saved source).
 */
export function resultSource(
  job: VersionRun,
  parentItemId: string,
  { parent, source }: VersionSource = {},
) {
  const from = parent || { input: source ? resultInput(source) : {} };
  return {
    parentItemId,
    ...(job.parentJobId ? { parentJobId: job.parentJobId } : {}),
    ...(isVersion(job, from) ? {} : { derived: true as const }),
  };
}
