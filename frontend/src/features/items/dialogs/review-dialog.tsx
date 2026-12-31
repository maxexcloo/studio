// The Check Prompt dialog, loaded when first opened.
import { useMutation } from "@tanstack/solid-query";
import { Plus, X } from "lucide";
import { createSignal, For, onSettled, Show } from "solid-js";

import { afterPaint } from "../../../lib/screen/after-paint";
import { desktop } from "../../../lib/screen/viewport";
import { Button } from "../../../ui/buttons/button";
import { Select } from "../../../ui/fields/select";
import { TextArea } from "../../../ui/fields/text-field";
import { DialogFooter } from "../../../ui/layers/modal";
import { Sheet } from "../../../ui/layers/sheet";
import { LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { toast } from "../../../ui/notices/toast";
import type { Checked, Review, Written } from "./review-prompt";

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
    <Select
      label={props.item.label}
      value={String(rows().findIndex((r) => r.checked))}
      onChange={(i) => rows()[Number(i)]?.onSelect?.()}
      options={rows().map((r, i) => ({ value: String(i), label: r.label, section: r.section }))}
    />
  );
}

export default function ReviewDialog(props: {
  review: Review;
  open: boolean;
  onClose: () => void;
}) {
  const [prompts, setPrompts] = createSignal<{ text: string; written?: string }[]>([{ text: "" }]);
  const writer = useMutation(() => ({
    mutationFn: () => props.review.write(),
    meta: { inlineError: true },
    onSuccess: (result: Written) => {
      const list = result.prompts.filter((p) => p.trim());
      setPrompts(list.length ? list.map((text) => ({ text, written: text })) : [{ text: "" }]);
    },
  }));
  const queue = useMutation(() => ({
    mutationFn: (list: Checked[]) => props.review.run(list, writer.data?.shape),
    meta: { inlineError: true },
    onSuccess: () => props.onClose(),
    onError: (e: Error) => props.open || toast.error(`${failed()}. ${e.message}`),
  }));
  const failed = () =>
    props.review.kind === "video" ? "Couldn't Start the Video" : "Couldn't Start the Image";
  const write = () => {
    queue.reset();
    setPrompts([{ text: "" }]);
    writer.mutate();
  };
  // Once it shows: a mutation under way holds back what was written with it, the opening included.
  onSettled(() => afterPaint(write));
  const readyPrompts = () =>
    prompts()
      .filter((p) => p.text.trim())
      .map(({ text, written }): Checked => {
        const { from = [], made } = writer.data ?? {};
        return {
          prompt: text.trim(),
          // One changed since runs from what was written, which Studio then says was changed by hand.
          history: made && written ? [...from, { ...made, prompt: written.trim() }] : undefined,
        };
      });
  const updateAt = (index: number, value: string) =>
    setPrompts((all) => all.map((p, i) => (i === index ? { ...p, text: value } : p)));
  const removeAt = (index: number) =>
    setPrompts((all) => (all.length > 1 ? all.filter((_, i) => i !== index) : all));
  const addPrompt = () => setPrompts((all) => [...all, { text: "" }]);
  const run = (e: Event) => {
    e.preventDefault();
    const list = readyPrompts();
    if (list.length && !writer.isPending && !queue.isPending) queue.mutate(list);
  };
  return (
    <Sheet
      open={props.open}
      onOpenChange={(o) => !o && props.onClose()}
      title={prompts().length > 1 ? `Check Prompts (${prompts().length})` : "Check Prompt"}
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
            disabled={!readyPrompts().length || writer.isPending || queue.isPending}
          >
            {readyPrompts().length > 1 ? `Run ${readyPrompts().length}` : "Run"}
          </Button>
        </DialogFooter>
      }
    >
      {/* A phone's sheet is full height, which the prompt takes rather than leaving it bare. */}
      <form id="review-prompt" onSubmit={run} class="flex min-h-full flex-col gap-4">
        <p class="text-sm text-muted">
          {prompts().length > 1
            ? "Edit or remove prompts before queueing each one."
            : "Edit the assistant's prompt before it runs."}
        </p>
        <Show when={!writer.isPending && writer.data?.summary}>
          {(summary) => <p class="rounded-md bg-default px-3 py-2 text-sm">{summary()}</p>}
        </Show>
        <Failure title="Couldn't Write the Prompt" error={writer.error} />
        <Failure title={failed()} error={queue.error} />
        {/* The field stays while the prompt is written, so the dialog keeps its size. */}
        <Show
          when={prompts().length > 1}
          fallback={
            <div class="relative flex flex-1">
              <TextArea
                hideLabel
                label="Prompt"
                class="flex-1"
                value={prompts()[0]?.text ?? ""}
                onChange={(v) => updateAt(0, v)}
                readOnly={writer.isPending}
                rows={3}
                // Desktop types straight into the prompt; phones keep the keyboard down until a tap.
                ref={(el) => desktop() && requestAnimationFrame(() => el.focus())}
              />
              <Show when={writer.isPending}>
                <LoadingState label="Writing Prompt…" class="absolute inset-0" />
              </Show>
            </div>
          }
        >
          <div class="space-y-3">
            <For each={prompts()} keyed={false}>
              {(text, i) => (
                <div class="space-y-1">
                  <div class="flex items-center justify-between">
                    <span class="text-xs font-medium text-muted">Prompt {i + 1}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      label={`Remove Prompt ${i + 1}`}
                      onClick={() => removeAt(i)}
                    >
                      <Icon of={X} />
                    </Button>
                  </div>
                  <TextArea
                    hideLabel
                    label={`Prompt ${i + 1}`}
                    value={text().text}
                    onChange={(v) => updateAt(i, v)}
                    rows={3}
                  />
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={!writer.isPending}>
          <div>
            <Button variant="ghost" size="sm" onClick={addPrompt}>
              <Icon of={Plus} />
              Add Prompt
            </Button>
          </div>
        </Show>
        <Show when={props.review.settings().length && prompts().length === 1}>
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
