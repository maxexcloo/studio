import { useNavigate } from "@solidjs/router";
import { createEffect, createSignal, untrack } from "solid-js";
import type { LibraryEntry } from "studio-web/types";

import { useLoraTest } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { Modal } from "../../ui/modal";
import { Select } from "../../ui/select";
import { SwitchRow } from "../../ui/switch";
import { TextArea } from "../../ui/text-field";
import { dataOf } from "./parts";

const STRENGTHS = ["0.4", "0.6", "0.8", "1.0", "1.2"];

/** LoRA Test: a comparison that sweeps strengths, with a run without it, on one prompt. */
export function LoraTest(props: { lora: LibraryEntry; onClose: () => void }) {
  const test = useLoraTest();
  const models = useModels();
  const navigate = useNavigate();
  const d = untrack(() => dataOf(props.lora));
  const fits = () =>
    (models.data ?? []).filter((m) => m.capabilities.loras && m.family === d.family);
  const [prompt, setPrompt] = createSignal(
    `${d.triggers?.[0] ? `${d.triggers[0]}, ` : ""}portrait of a woman by a window, soft natural light`,
  );
  const [model, setModel] = createSignal<string>();
  const [strengths, setStrengths] = createSignal(["0.6", "0.8", "1.0"]);
  const [without, setWithout] = createSignal(true);
  const chosen = () => model() ?? fits()[0]?.id ?? "";
  const run = () =>
    test.mutate({
      lora: props.lora.name,
      model: chosen(),
      prompt: prompt(),
      strengths: strengths().map(Number).sort(),
      without: without(),
    });
  // Studio answers with the comparison it made; open it there.
  createEffect(
    () => test.data?.id,
    (id) => {
      if (!id) return;
      props.onClose();
      navigate(`/compare/${id}`);
    },
  );
  return (
    <Modal
      open
      onOpenChange={() => props.onClose()}
      title={`Test ${props.lora.name}`}
      class="w-[min(30rem,calc(100vw-2rem))]"
    >
      <div class="space-y-4 px-6 pb-5">
        <TextArea
          label="Prompt"
          value={prompt()}
          onChange={setPrompt}
          rows={3}
          class="text-base md:text-sm"
        />
        <div class="space-y-1.5">
          <p class="label">Model</p>
          <Select
            label="Model"
            value={modelName(models.data, chosen())}
            options={fits().map((m) => modelName(models.data, m.id))}
            onChange={(n) => setModel(fits().find((m) => modelName(models.data, m.id) === n)?.id)}
          />
        </div>
        <div class="space-y-1.5">
          <p class="label">Strengths</p>
          <Chips
            label="Strengths"
            options={STRENGTHS}
            value={strengths()}
            onChange={setStrengths}
          />
        </div>
        <SwitchRow
          label="Include Without"
          hint="One run without the LoRA, as the baseline."
          checked={without()}
          onChange={setWithout}
        />
        <p class="text-xs text-muted">
          {strengths().length + (without() ? 1 : 0)} runs, same seed, side by side in Compare.
        </p>
        <div class="flex justify-end gap-2">
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button
            variant="brand"
            disabled={!strengths().length || !chosen() || test.isPending}
            onClick={run}
          >
            Run Test
          </Button>
        </div>
      </div>
    </Modal>
  );
}
