// The Review Prompt dialog, loaded when first opened.
import { useMutation } from "@tanstack/solid-query";
import { createEffect, createSignal, For, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Labelled } from "../../ui/group";
import type { MenuItem } from "../../ui/menu";
import { DialogFooter } from "../../ui/modal";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import type { Review } from "./review-prompt";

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

/** A menu's `choice` row as a select: the same options, picked the same way. */
function Setting(props: { item: MenuItem }) {
  const rows = () => props.item.items ?? [];
  return (
    <Labelled label={props.item.label}>
      <Select
        label={props.item.label}
        value={String(rows().findIndex((r) => r.checked))}
        onChange={(i) => rows()[Number(i)]?.onSelect?.()}
        options={rows().map((r, i) => ({ value: String(i), label: r.label, section: r.section }))}
      />
    </Labelled>
  );
}

export default function ReviewDialog(props: {
  review: Review;
  open: boolean;
  onClose: () => void;
}) {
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
    setPrompt("");
    writer.mutate();
  };
  // Each opening writes afresh.
  createEffect(
    () => props.open,
    (o) => {
      if (o) write();
    },
  );
  const run = (e: Event) => {
    e.preventDefault();
    if (prompt().trim() && !writer.isPending && !queue.isPending) queue.mutate(prompt().trim());
  };
  return (
    <Sheet
      open={props.open}
      onOpenChange={(o) => !o && props.onClose()}
      title="Review Prompt"
      placement="right"
      tall={!desktop()}
      footer={
        <DialogFooter
          leading={
            <Button variant="secondary" disabled={writer.isPending} onClick={write}>
              Write Again
            </Button>
          }
        >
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
      {/* A phone's sheet is full height, which the prompt takes rather than leaving it bare. */}
      <form id="review-prompt" onSubmit={run} class="flex min-h-full flex-col gap-4">
        <p class="text-sm text-muted">Edit the assistant's prompt before it runs.</p>
        <Failure title="Couldn't Write the Prompt" error={writer.error} />
        <Failure
          title={
            props.review.kind === "video" ? "Couldn't Start the Video" : "Couldn't Start the Image"
          }
          error={queue.error}
        />
        {/* The field stays while the prompt is written, so the dialog keeps its size. */}
        <div class="relative flex flex-1">
          <TextArea
            label="Prompt"
            class="flex-1"
            value={prompt()}
            onChange={setPrompt}
            readOnly={writer.isPending}
            rows={3}
            // Desktop types straight into the prompt; phones keep the keyboard down until a tap.
            ref={(el) => desktop() && requestAnimationFrame(() => el.focus())}
          />
          <Show when={writer.isPending}>
            <LoadingState label="Writing Prompt…" class="absolute inset-0" />
          </Show>
        </div>
        <Show when={props.review.settings().length}>
          <div class="grid grid-cols-2 gap-4">
            <For each={props.review.settings()} keyed={false}>
              {(item) => <Setting item={item()} />}
            </For>
          </div>
        </Show>
      </form>
    </Sheet>
  );
}
