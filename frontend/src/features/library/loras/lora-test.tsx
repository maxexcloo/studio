import { useNavigate } from "@solidjs/router";
import { createSignal, Show, untrack } from "solid-js";

import type { LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { modelState } from "../../../data/models/models";
import { byName } from "../../../lib/lists/sort";
import { noop } from "../../../queries/client/client";
import { wordsOf } from "../../../queries/library/library";
import { localModel, makes, useModels } from "../../../queries/models/models";
import { useCompareRun } from "../../../queries/plugins/compare";
import { Button } from "../../../ui/buttons/button";
import { Select } from "../../../ui/fields/select";
import { TextArea } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { byHeading } from "../../../ui/menus/menu-items";
import { Labelled } from "../../../ui/rows/group";
import { strengthSweep } from "../../composer/compare/compare";
import { switchKind, updateDraft } from "../../composer/draft/draft";
import { useLoraActivation, useLoraInfo } from "./queries";

/** Test a LoRA: compares its strengths on a local image model, at once or set up in the composer. */
export function LoraTest(props: { open: boolean; lora: LibraryEntry; onClose: () => void }) {
  const models = useModels();
  const navigate = useNavigate();
  const activation = useLoraActivation();
  const d = untrack(() => dataOf(props.lora));
  const images = () =>
    (models.data ?? []).filter((m) => makes(m, "image")).toSorted((a, b) => byName(a, b));
  const [model, setModel] = createSignal<string>();
  const chosen = () =>
    model() ?? (images().find((m) => m.state === "resident") ?? images()[0])?.id ?? "";
  const [prompt, setPrompt] = createSignal(wordsOf(d).join(", ") || untrack(() => props.lora.name));
  const info = useLoraInfo(() => props.lora.id, chosen);
  const values = strengthSweep(d.strengthRange);
  const compare = useCompareRun();
  const run = () =>
    void compare
      .mutate({
        prompt: prompt(),
        title: `${props.lora.name} Strengths`,
        vary: {
          axis: "strength",
          base: { kind: "image", model: chosen(), settings: { count: 1 } },
          lora: props.lora.id,
          values: values.map(Number),
        },
      })
      .then(({ id }) => {
        if (!props.open) return;
        props.onClose();
        navigate(`/compare/${id}`);
      }, noop);
  const setUp = () => {
    switchKind("image");
    updateDraft({
      model: chosen(),
      prompt: prompt(),
      loras: [{ name: props.lora.id, strength: 1, enabled: true }],
      compare: {
        axis: "lora",
        values: [],
        loras: [{ name: props.lora.id, values }],
      },
    });
    props.onClose();
    navigate("/create");
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={`Test ${props.lora.name}`}
      size="lg"
      footer={
        <DialogFooter
          leading={
            <Show when={info.data?.managed}>
              <Button
                variant="secondary"
                disabled={activation.isPending}
                onClick={() =>
                  activation.mutate({ id: props.lora.id, load: !info.data?.available })
                }
              >
                {info.data?.available ? "Unload" : "Load"}
              </Button>
            </Show>
          }
        >
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button variant="secondary" disabled={!chosen()} onClick={setUp}>
            Compare in Composer
          </Button>
          <Button
            disabled={!chosen() || !prompt().trim()}
            pending={compare.isPending}
            onClick={run}
          >
            {`Compare · ${values.length}`}
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <Labelled label="Model">
          <Select
            hideLabel
            label="Model"
            value={chosen()}
            options={byHeading(images().map(localModel), (m) => ({
              value: m.id,
              label: `${m.name} · ${modelState(m.state)[0]}`,
            }))}
            onChange={setModel}
          />
          <Show when={info.data}>
            {(i) => (
              <p class="text-xs text-muted">
                {i().available
                  ? "Radiance offers it for this model."
                  : "Radiance doesn't offer it for this model."}
              </p>
            )}
          </Show>
        </Labelled>
        <TextArea label="Prompt" value={prompt()} onChange={setPrompt} rows={3} />
      </div>
    </Modal>
  );
}
