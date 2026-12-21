import { useNavigate } from "@solidjs/router";
import { createSignal, Show, untrack } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { byName } from "../../lib/sort";
import { useLoraActivation, useLoraInfo } from "../../queries/library";
import { makes, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Labelled } from "../../ui/group";
import { byFamily } from "../../ui/menu-items";
import { DialogFooter, Modal } from "../../ui/modal";
import { Select } from "../../ui/select";
import { TextArea } from "../../ui/text-field";
import { switchKind, updateDraft } from "../composer/draft";
import { dataOf } from "./parts";

/** Five strengths across the LoRA's suggested range, else around full strength. */
function sweep(range?: number[]) {
  const [low, high] = range ?? [];
  if (low === undefined || high === undefined || high <= low) return [0.25, 0.5, 0.75, 1, 1.25];
  return [0, 1, 2, 3, 4].map((n) => Math.round((low + ((high - low) * n) / 4) * 100) / 100);
}

/** Test a LoRA: stages a comparison of its strengths on a local image model in the composer. */
export function LoraTest(props: { open: boolean; lora: LibraryEntry; onClose: () => void }) {
  const models = useModels();
  const navigate = useNavigate();
  const activation = useLoraActivation();
  const d = untrack(() => dataOf(props.lora));
  const images = () =>
    (models.data ?? []).filter((m) => makes(m, "image")).toSorted((a, b) => byName(a, b));
  const [model, setModel] = createSignal<string>();
  const chosen = () => model() ?? images()[0]?.id ?? "";
  const [prompt, setPrompt] = createSignal(
    d.triggers?.join(", ") || untrack(() => props.lora.name),
  );
  const info = useLoraInfo(() => props.lora.id, chosen);
  const compare = () => {
    switchKind("image");
    updateDraft({
      model: chosen(),
      prompt: prompt(),
      loras: [{ name: props.lora.id, strength: 1, enabled: true }],
      compare: { axis: "lora", lora: props.lora.id, values: sweep(d.strengthRange).map(String) },
    });
    props.onClose();
    navigate("/create");
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onClose()}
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
          <Button disabled={!chosen() || !prompt().trim()} onClick={compare}>
            Compare
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <Labelled label="Model">
          <Select
            label="Model"
            value={chosen()}
            options={byFamily(
              images().map((m) => ({ ...m, family: m.familyName ?? "Other" })),
              (m) => ({ value: m.id, label: m.name }),
            )}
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
        <Labelled label="Prompt">
          <TextArea label="Prompt" value={prompt()} onChange={setPrompt} rows={3} />
        </Labelled>
      </div>
    </Modal>
  );
}
