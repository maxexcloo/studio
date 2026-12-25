import { Show } from "solid-js";

import { useConfirmAvoid, useDismissAsk, useSuggestedAvoids } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Page } from "../../ui/page";

/** What Dream's passes suggest avoiding, one at a time: Confirm makes it a rule everywhere, Dismiss stops suggesting it. */
export function AvoidSuggestion() {
  const suggested = useSuggestedAvoids();
  const confirm = useConfirmAvoid();
  const dismiss = useDismissAsk();
  return (
    <Show when={suggested.data?.[0]}>
      {(ask) => (
        <Page class="flex shrink-0 items-center gap-2 pb-2 text-sm">
          <span class="min-w-0 flex-1 truncate">
            Avoid “{ask().phrase}” everywhere? <span class="text-muted">You often dislike it.</span>
          </span>
          <Button
            size="sm"
            variant="tertiary"
            disabled={dismiss.isPending}
            onClick={() => dismiss.mutate(ask().id)}
          >
            Dismiss
          </Button>
          <Button size="sm" variant="secondary" onClick={() => confirm(ask().phrase)}>
            Confirm
          </Button>
        </Page>
      )}
    </Show>
  );
}
