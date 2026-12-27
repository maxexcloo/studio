import { useNavigate } from "@solidjs/router";
import { Show } from "solid-js";

import { useConfirmAvoid, useDismissAsk, useSuggestedAvoids } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Page } from "../../ui/page";
import { toast } from "../../ui/toast";

/** What Dream's passes suggest avoiding, one at a time: Confirm makes it a rule everywhere, Dismiss stops suggesting it. */
export function AvoidSuggestion() {
  const suggested = useSuggestedAvoids();
  const confirm = useConfirmAvoid();
  const dismiss = useDismissAsk();
  const navigate = useNavigate();
  const avoid = (phrase: string) =>
    confirm(phrase)?.then(
      () =>
        toast.success(`Added “${phrase}” to Never`, {
          action: { label: "Open", onClick: () => navigate("/dream-settings/taste") },
        }),
      // The shared toast reports a failed save.
      () => {},
    );
  return (
    <Show when={suggested.data?.[0]}>
      {(ask) => (
        <Page class="flex shrink-0 items-center gap-2 pb-2 text-sm">
          <span
            class="line-clamp-2 min-w-0 flex-1 wrap-break-word"
            title={`Avoid “${ask().phrase}” everywhere? You often dislike it.`}
          >
            Avoid “{ask().phrase}” everywhere? <span class="text-muted">You often dislike it.</span>
          </span>
          <Button
            size="sm"
            variant="tertiary"
            class="shrink-0"
            disabled={dismiss.isPending}
            onClick={() => dismiss.mutate(ask().id)}
          >
            Dismiss
          </Button>
          <Button
            size="sm"
            variant="secondary"
            class="shrink-0"
            onClick={() => void avoid(ask().phrase)}
          >
            Confirm
          </Button>
        </Page>
      )}
    </Show>
  );
}
