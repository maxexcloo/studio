// Review Prompt: the assistant writes an item's prompt (a motion to animate, a change to recreate)
// in the open dialog, and Run queues exactly the prompt shown.
import { useMutation } from "@tanstack/solid-query";
import { createSignal, onSettled, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { DialogFooter } from "../../ui/modal";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";

type Review = {
  /** What Run makes, for its failure. */
  kind: string;
  write: () => Promise<string>;
  run: (prompt: string) => Promise<unknown>;
};

const [open, setOpen] = createSignal<Review>();
/** Opens Review Prompt, which writes the prompt at once and queues it on Run. */
export const reviewPrompt = (review: Review) => setOpen(review);

export function ReviewPrompt() {
  return (
    <Show when={open()}>{(r) => <ReviewDialog review={r()} onClose={() => setOpen()} />}</Show>
  );
}

function Failure(props: { title: string; error: Error | null }) {
  return (
    <Show when={props.error}>
      {(e) => (
        <div role="alert" class="text-sm">
          <p class="font-medium text-danger">{props.title}</p>
          <p class="text-muted">{e().message}</p>
        </div>
      )}
    </Show>
  );
}

function ReviewDialog(props: { review: Review; onClose: () => void }) {
  const [prompt, setPrompt] = createSignal("");
  const writer = useMutation(() => ({
    mutationFn: () => props.review.write(),
    meta: { inlineError: true },
    onSuccess: (text: string) => setPrompt(text),
  }));
  const queue = useMutation(() => ({
    mutationFn: (text: string) => props.review.run(text),
    meta: { inlineError: true },
    onSuccess: () => props.onClose(),
  }));
  const write = () => {
    queue.reset();
    writer.mutate();
  };
  onSettled(write);
  const run = (e: Event) => {
    e.preventDefault();
    if (prompt().trim() && !writer.isPending && !queue.isPending) queue.mutate(prompt().trim());
  };
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && props.onClose()}
      title="Review Prompt"
      placement="right"
      tall
      footer={
        <DialogFooter>
          <Button variant="secondary" disabled={writer.isPending} onClick={write}>
            Write Again
          </Button>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="review-prompt"
            disabled={!prompt().trim() || writer.isPending || queue.isPending}
          >
            Run
          </Button>
        </DialogFooter>
      }
    >
      <form id="review-prompt" onSubmit={run} class="flex min-h-0 flex-1 flex-col gap-4">
        <Failure title="Couldn't Write the Prompt" error={writer.error} />
        <Failure
          title={
            props.review.kind === "video" ? "Couldn't Queue the Video" : "Couldn't Queue the Image"
          }
          error={queue.error}
        />
        <Show when={!writer.isPending} fallback={<LoadingState label="Writing Prompt…" />}>
          <TextArea
            label="Prompt"
            value={prompt()}
            onChange={setPrompt}
            rows={6}
            class="text-base md:text-sm"
            // Desktop types straight into the prompt; phones keep the keyboard down until a tap.
            ref={(el) => desktop() && requestAnimationFrame(() => el.focus())}
          />
        </Show>
      </form>
    </Sheet>
  );
}
