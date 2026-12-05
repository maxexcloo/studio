// The one confirmation before failed runs are cleared, from Create or Settings › Queue.
import { confirm } from "@/ui/feedback";

export async function clearFailedRuns(clear: () => void) {
  const message = "Failed runs leave Create and the queue.";
  if (await confirm({ confirm: "Clear", message, title: "Clear Failed Runs" })) clear();
}
