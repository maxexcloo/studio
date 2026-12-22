import { queryClient } from "../../queries/client";
import { meQuery, useSubmitProblems } from "../../queries/settings";
import { Button } from "../../ui/button";
import { captureContext } from "./problem-context";
import { currentViewport } from "./problem-viewport";

/** Reports a crash from the crash screen, where the account menu's Report Problem is out of reach. */
export function CrashReport(props: { error: unknown }) {
  const submit = useSubmitProblems();
  return (
    <Button
      variant="secondary"
      disabled={submit.isPending || submit.isSuccess}
      onClick={() =>
        submit.mutate({
          ...captureContext(
            location.pathname,
            // Read from the cache: asking for the account again here loops when that request is what failed.
            queryClient.getQueryData(meQuery.queryKey)?.version ?? "",
            currentViewport(),
          ),
          // Studio takes a note of up to 1,000 characters.
          note: `Crash: ${(props.error as Error | undefined)?.stack ?? String(props.error)}`.slice(
            0,
            1000,
          ),
        })
      }
    >
      {submit.isSuccess ? "Reported" : "Report Problem"}
    </Button>
  );
}
