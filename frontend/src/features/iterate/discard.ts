import { api } from "../../api/client";
import type { StoreJob } from "../../api/types.gen";
import { keys, queries } from "../../data/core";
import { count } from "../../lib/format";
import { queryClient, reportError } from "../../queries/client";
import { useCancel } from "../../queries/jobs";
import { useBulk, useDelete } from "../../queries/media";
import { confirmAction } from "../gallery/dialogs";
import { noop } from "../gallery/item-jobs";
import type { Step, Trail } from "./steps";
import { dropStep, keepTrail, leaveTrail, setStartedFrom } from "./trail";

/** The most items one bulk request takes. */
const BULK = 100;

/** Delete for a step or a whole trail, each confirmed: it stops their jobs, then deletes their results. */
export function useDiscard(steps: () => Step[] = () => []) {
  const cancel = useCancel(),
    del = useDelete(),
    bulk = useBulk();
  const stop = (jobs: StoreJob[]) =>
    Promise.all(
      jobs
        .filter((job) => ["queued", "running"].includes(job.status))
        .map((job) => cancel.mutate(job.id).catch(noop)),
    );

  const removeStep = async (step: Step) => {
    keepTrail();
    await stop(step.jobs);
    // Read again, as a result may have arrived meanwhile.
    const { items } = steps().find((s) => s.key === step.key) ?? step;
    await Promise.all(items.map((m) => del.mutate(m.id).catch(noop)));
    dropStep(step.key);
  };
  const removeTrail = async (ref: string) => {
    leaveTrail(ref);
    const jobs = await queryClient.fetchQuery(queries.queueJobs());
    await stop(jobs.filter((job) => job.originRef === ref));
    // Listings leave out disliked items unless asked for them.
    const found = await Promise.all(
      [{}, { verdict: "hide" }].map((verdict) =>
        api.request("GET /api/media", { query: { ...verdict, "origin-ref": ref, ids: "true" } }),
      ),
    );
    const ids = found.flatMap((list) => list.ids ?? []);
    let failed = 0;
    for (let at = 0; at < ids.length; at += BULK) {
      const results = await bulk.mutate({ action: "delete", ids: ids.slice(at, at + BULK) });
      failed += (results ?? []).filter((r) => r.error).length;
    }
    if (failed) reportError(`Couldn't delete ${count(failed, "item")}.`);
  };

  return {
    step: (step: Step) => {
      // The picture a trail started from belongs to the gallery, so it only leaves the trail.
      if (step.key.startsWith("from:")) return void setStartedFrom(undefined);
      const items = step.items.length;
      confirmAction({
        title: "Delete Step",
        action: "Delete",
        body: `${items ? `Delete this step's ${count(items, "item")}? ` : ""}This can't be undone.`,
        danger: true,
        run: () => void removeStep(step),
      });
    },
    trail: (t: Trail) =>
      confirmAction({
        title: "Delete Trail",
        action: "Delete",
        body: "Delete every picture in this trail? This can't be undone.",
        danger: true,
        run: () =>
          void removeTrail(t.ref)
            .catch(reportError)
            .finally(() => {
              // Items no page has loaded leave no trace of their set to refresh by.
              for (const queryKey of [keys.sets, keys.mediaLists])
                void queryClient.invalidateQueries({ queryKey });
            }),
      }),
  };
}
