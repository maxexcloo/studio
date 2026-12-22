import { X } from "lucide";
import { createSignal, createUniqueId, For, Show, untrack } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { JSONValue } from "../../api/types.gen";
import { useRunCall } from "../../queries/chat";
import { useLoraTitle } from "../../queries/library";
import { modelName, useMediaModels, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { ErrorMessage } from "../../ui/error-message";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { PickerChip } from "../../ui/picker-chip";
import { Select } from "../../ui/select";
import { Stepper } from "../../ui/stepper";
import { TextArea } from "../../ui/text-field";
import { ModelList } from "../composer/model-list";
import { ASPECTS } from "../composer/profile";
import { type CallInputs, maxCount, singleItem, takesPrompt, withInputs } from "./call";

/**
 * Edit & Run: a generation call's prompts, model, count, aspect, LoRAs and items, run as a new call
 * in the thread once changed.
 */
export function CallEditor(props: {
  chat: string;
  call: { id: string; name: string; arguments?: string };
  inputs: CallInputs;
  onClose: () => void;
}) {
  const form = createUniqueId();
  const run = useRunCall(true);
  const media = useMediaModels();
  const models = useModels();
  const titleOf = useLoraTitle();
  // The editor starts from the call as it was: a call without a count made one, and one that took
  // no words of its own, as an edit from a template, has an empty field for them.
  const before = untrack(() => ({
    ...props.inputs,
    prompts:
      props.inputs.prompts.length || !takesPrompt(props.call.name) ? props.inputs.prompts : [""],
    count: maxCount(props.call.name) ? props.inputs.count || 1 : 0,
  }));
  const [inputs, setInputs] = createSignal<CallInputs>(structuredClone(before));
  const set = (patch: Partial<CallInputs>) => setInputs((i) => ({ ...i, ...patch }));
  const generate = () => props.call.name === "generate";
  // A generation keeps the prompts with words in; any other call's one field may stay empty.
  const prompts = () =>
    inputs()
      .prompts.map((p) => p.trim())
      .filter((p) => p || !generate());
  const ready = () =>
    !run.isPending &&
    (!generate() || prompts().length > 0) &&
    (!props.inputs.items.length || generate() || inputs().items.length > 0);
  const submit = (e: Event) => {
    e.preventDefault();
    if (!ready()) return;
    const after = { ...inputs(), prompts: prompts() };
    void run
      .mutate({
        id: props.chat,
        callId: props.call.id,
        arguments: withInputs(props.call.name, props.call.arguments, before, after) as JSONValue,
      })
      .then(
        () => props.onClose(),
        () => {},
      );
  };
  const list = () => media.loaded(inputs().kind);
  const current = () => list().find((m) => m.id === inputs().model);
  const removable = () => !singleItem(props.call.name);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && props.onClose()}
      title="Edit & Run"
      size="xl"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!ready()}>
            Run
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={submit} class="space-y-4">
        <For each={inputs().prompts} keyed={false}>
          {(prompt, i) => (
            <TextArea
              label={inputs().prompts.length > 1 ? `Prompt ${i + 1}` : "Prompt"}
              value={prompt()}
              rows={3}
              onChange={(v) => set({ prompts: inputs().prompts.with(i, v) })}
            />
          )}
        </For>
        <div class="flex flex-wrap items-center gap-2">
          <Show when={props.inputs.model || props.call.name !== "more_like_this"}>
            <PickerChip
              label="Model"
              tall
              useDefault={{ differs: !!inputs().model, reset: () => set({ model: "" }) }}
              text={
                current()?.name ||
                (inputs().model
                  ? modelName(models.isSuccess ? models.data : undefined, inputs().model)
                  : "Default Model")
              }
            >
              {(close) => (
                <ModelList
                  list={list()}
                  current={inputs().model}
                  onPick={(m) => {
                    set({ model: m.id });
                    close();
                  }}
                />
              )}
            </PickerChip>
          </Show>
          <Show when={generate()}>
            <Select
              label="Aspect"
              class="w-32"
              value={inputs().aspect}
              onChange={(aspect) => set({ aspect })}
              options={[{ value: "", label: "Default" }, ...ASPECTS[inputs().kind]]}
            />
          </Show>
        </div>
        <Show when={maxCount(props.call.name)}>
          <Stepper
            label="Count"
            value={inputs().count}
            min={1}
            max={maxCount(props.call.name)}
            onChange={(count) => set({ count })}
          />
        </Show>
        <Show when={inputs().loras.length}>
          <div class="flex flex-wrap gap-1.5 pointer-coarse:gap-y-3" aria-label="LoRAs">
            <For each={inputs().loras}>
              {(l) => (
                <Chip
                  size="sm"
                  removeLabel={`Remove ${titleOf(l.name)}`}
                  onRemove={() => set({ loras: inputs().loras.filter((x) => x !== l) })}
                >
                  {l.strength === undefined ? titleOf(l.name) : `${titleOf(l.name)} ${l.strength}`}
                </Chip>
              )}
            </For>
          </div>
        </Show>
        <Show when={inputs().items.length}>
          <div class="flex flex-wrap gap-2" aria-label="References">
            <For each={inputs().items}>
              {(id) => (
                <div class="relative size-16 shrink-0 overflow-hidden rounded-tile bg-default">
                  <img src={thumbUrl({ id })} alt="" class="size-full object-cover" />
                  <Show when={removable()}>
                    <Button
                      variant="secondary"
                      size="sm"
                      label="Remove Reference"
                      class="absolute top-0.5 right-0.5"
                      onClick={() => set({ items: inputs().items.filter((x) => x !== id) })}
                    >
                      <Icon of={X} />
                    </Button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={run.error}>{(err) => <ErrorMessage>{err().message}</ErrorMessage>}</Show>
      </form>
    </Modal>
  );
}
