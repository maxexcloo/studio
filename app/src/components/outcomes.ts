// One notice for actions Studio answers item by item, such as bulk gallery changes and retries.
import { notify } from "@/ui/feedback";

type Outcome = { error?: string | null };

/**
 * Acknowledges full success, or names how many of the total failed and why, as in
 * "2 of 5 not retried. The model is unavailable." Returns whether every item succeeded.
 */
export function reportOutcomes(
  outcomes: Outcome[] | null,
  total: number,
  verb: string,
  done?: string,
  undo?: () => void,
) {
  const failed = (outcomes ?? []).filter((outcome) => outcome.error);
  if (failed.length === 0) {
    if (done) notify(done, "success", undo);
    return true;
  }
  const reasons = [...new Set(failed.map((outcome) => outcome.error))].join(" ");
  notify(`${failed.length} of ${total} not ${verb}. ${reasons}`, "warning");
  return false;
}
