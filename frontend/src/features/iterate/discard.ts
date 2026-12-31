import { useNavigate } from "@solidjs/router";

import { api, StudioError } from "../../api/client";
import type { StoreJob } from "../../api/types.gen";
import { inSession, listing, newTrailPath, trail } from "../../app/openers/trails";
import { keys, queries } from "../../data/cache/queries";
import { count } from "../../lib/values/format";
import { noop, queryClient, reportError } from "../../queries/client/client";
import { useCancel } from "../../queries/jobs/jobs";
import { useBulk, useDelete } from "../../queries/media/media";
import { confirmAction } from "../../ui/dialogs/dialogs";
import { dropStep, leaveTrail } from "../composer/prompt/trail";
import type { Step } from "./join";
import type { Trail } from "./steps";

/** The most items one bulk request takes. */
const BULK = 100;

/** The results of a job saving them, once it has: a job can't be stopped then. */
async function resultsOf(id: number) {
  for (let tries = 0; tries < 60; tries++) {
    const job = await api.request("GET /api/jobs/{id}", { params: { id: String(id) } });
    if (!["queued", "running", "cancelling"].includes(job.status))
      return (job.results ?? []).map((r) => r.id);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return [];
}

/** Delete for a step, a whole trail or chosen trails, each confirmed: it stops their jobs, then deletes their results. */
export function useDiscard(steps: () => Step[] = () => []) {
  const navigate = useNavigate();
  const cancel = useCancel(),
    del = useDelete(),
    bulk = useBulk();
  /**
   * Stops jobs still making results, and clears failed ones so they don't run again by themselves.
   * Returns the results of jobs already saving theirs, once saved, as those can't be stopped.
   */
  const stop = async (jobs: StoreJob[]) => {
    const saved = await Promise.all(
      jobs
        .filter((job) => ["queued", "running", "failed"].includes(job.status))
        .map((job) =>
          cancel.mutate(job.id).then(
            () => [],
            (error) =>
              error instanceof StudioError && error.status === 409 ? resultsOf(job.id) : [],
          ),
        ),
    );
    return saved.flat();
  };

  const removeStep = async (step: Step) => {
    // Clips animated from the step's pictures go with it.
    const pictures = new Set(step.items.map((m) => m.id));
    const queued = await queryClient.fetchQuery(queries.queueJobs()).catch(() => []);
    const jobs = new Map(
      [
        ...step.jobs,
        ...queued.filter(
          (job) => `set:${job.setId}` === step.key || pictures.has(job.parentId ?? 0),
        ),
      ].map((job) => [job.id, job]),
    );
    const saved = await stop([...jobs.values()]);
    // Read again, as a result may have arrived meanwhile.
    const { items } = steps().find((s) => s.key === step.key) ?? step;
    await Promise.all(
      [...items.map((m) => m.id), ...saved].map((id) => del.mutate(id).catch(noop)),
    );
    dropStep(step.key);
  };
  const removeTrails = async (refs: string[]) => {
    // An open trail's address gives way to a fresh one's.
    if (refs.includes(trail()) && inSession() && !listing())
      navigate(newTrailPath(), { replace: true });
    for (const ref of refs) leaveTrail(ref);
    const jobs = await queryClient.fetchQuery(queries.queueJobs());
    // The listing below finds the results of jobs that were saving them.
    await stop(jobs.filter((job) => refs.includes(job.originRef ?? "")));
    const found = await Promise.all(
      refs.map(async (ref) => {
        const list = await api.request("GET /api/media", {
          query: { "origin-ref": ref, verdict: "any", review: "any", ids: "true" },
        });
        return { ref, ids: list.ids ?? [] };
      }),
    );
    const ids = found.flatMap((f) => f.ids);
    const failed = new Set<number>();
    for (let at = 0; at < ids.length; at += BULK) {
      const results = await bulk.mutate({ action: "delete", ids: ids.slice(at, at + BULK) });
      for (const r of results ?? []) if (r.error) failed.add(r.id);
    }
    if (failed.size) reportError(`Couldn't delete ${count(failed.size, "item")}.`);
    return found.filter((f) => f.ids.some((id) => failed.has(id))).map((f) => f.ref);
  };
  /** Deletes the trails; onDone hears which failed, every one when the deleting did. */
  const run = (refs: string[], onDone?: (refs: string[], failed: string[]) => void) =>
    void removeTrails(refs)
      .catch((error: unknown) => {
        reportError(error);
        return refs;
      })
      .then((failed) => {
        onDone?.(refs, failed);
        // Items no page has loaded leave no trace of their set to refresh by.
        for (const queryKey of [keys.sets, keys.mediaLists])
          void queryClient.invalidateQueries({ queryKey });
      });

  return {
    step: (step: Step) => {
      const items = step.items.length;
      confirmAction({
        title: "Delete Step",
        action: "Delete",
        body: `${items ? `Delete this step's ${count(items, "item")}? ` : ""}This can't be undone.`,
        danger: true,
        run: () => void removeStep(step).catch(reportError),
      });
    },
    trail: (t: Trail) =>
      confirmAction({
        title: "Delete Session",
        action: "Delete",
        body: "Delete every picture in this session? This can't be undone.",
        danger: true,
        run: () => run([t.ref]),
      }),
    /** Deletes trails already confirmed; onDone hears which of them failed. */
    now: (list: Trail[], onDone?: (refs: string[], failed: string[]) => void) =>
      run(
        list.map((t) => t.ref),
        onDone,
      ),
    /** The trails chosen in the list, all at once; onDone hears which of them failed. */
    trails: (list: Trail[], onDone?: (refs: string[], failed: string[]) => void) =>
      confirmAction({
        title: list.length === 1 ? "Delete Session" : `Delete ${count(list.length, "Session")}`,
        action: "Delete",
        body: `Delete every picture in ${list.length === 1 ? "this session" : "these sessions"}? This can't be undone.`,
        danger: true,
        run: () =>
          run(
            list.map((t) => t.ref),
            onDone,
          ),
      }),
  };
}
