import { X } from "lucide";
import { createSignal, createUniqueId, For, Show, untrack } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { JSONValue } from "../../../api/types.gen";
import { strengthFirst } from "../../../lib/values/format";
import { useLoraTitle } from "../../../queries/library/library";
import { useMediaModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Chip } from "../../../ui/buttons/chips";
import { Select } from "../../../ui/fields/select";
import { Stepper } from "../../../ui/fields/stepper";
import { TextArea } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { Labelled } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { ModelSelect } from "../../models/model-select";
import { ASPECTS } from "../../models/profile";
import { type CallInputs, maxCount, singleItem, takesPrompt, withInputs } from "./call";
import { useRunCall } from "./queries";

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
  // Audio has no shape.
  const aspects = () => {
    const kind = inputs().kind;
    return kind === "audio" ? undefined : ASPECTS[kind];
  };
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
            <Labelled label={inputs().prompts.length > 1 ? `Prompt ${i + 1}` : "Prompt"}>
              <TextArea
                hideLabel
                label={inputs().prompts.length > 1 ? `Prompt ${i + 1}` : "Prompt"}
                value={prompt()}
                rows={3}
                onChange={(v) => set({ prompts: inputs().prompts.with(i, v) })}
              />
            </Labelled>
          )}
        </For>
        <div>
          <Show when={props.inputs.model || props.call.name !== "more_like_this"}>
            <Row label="Model" stack>
              <ModelSelect
                label="Model"
                models={list()}
                value={inputs().model || undefined}
                unset={props.inputs.recipe || "Default"}
                onChange={(model) => set({ model: model ?? "" })}
              />
            </Row>
          </Show>
          <Show when={generate() && aspects()}>
            <Row label="Aspect" stack>
              <Select
                hideLabel
                label="Aspect"
                value={inputs().aspect}
                onChange={(aspect) => set({ aspect })}
                options={[{ value: "", label: "Default" }, ...aspects()!]}
              />
            </Row>
          </Show>
          <Show when={maxCount(props.call.name)}>
            <Row label="Count">
              <Stepper
                label="Count"
                value={inputs().count}
                min={1}
                max={maxCount(props.call.name)}
                onChange={(count) => set({ count })}
              />
            </Row>
          </Show>
        </div>
        <Show when={inputs().loras.length}>
          <div class="flex flex-wrap gap-1.5 pointer-coarse:gap-y-3" aria-label="LoRAs">
            <For each={inputs().loras}>
              {(l) => (
                <Chip
                  size="sm"
                  removeLabel={`Remove ${titleOf(l.name)}`}
                  onRemove={() => set({ loras: inputs().loras.filter((x) => x !== l) })}
                >
                  {strengthFirst(titleOf(l.name), l.strength)}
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
