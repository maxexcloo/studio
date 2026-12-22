import { ready } from "../../queries/client";
import { useMe, useSubmitProblems } from "../../queries/settings";
import { Button } from "../../ui/button";
import { captureContext } from "./problem-report";
import { currentViewport } from "./problem-viewport";

/** Reports a crash from the crash screen, where the account menu's Report Problem is out of reach. */
export function CrashReport(props: { error: unknown }) {
  const me = useMe();
  const submit = useSubmitProblems();
  return (
    <Button
      variant="secondary"
      disabled={submit.isPending || submit.isSuccess}
      onClick={() =>
        submit.mutate({
          ...captureContext(location.pathname, ready(me)?.version ?? "", currentViewport()),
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
