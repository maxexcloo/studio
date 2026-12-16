import { For } from "solid-js";

import { useModels } from "../../queries/models";
import { Select } from "../../ui/select";
import { TextArea, TextField } from "../../ui/text-field";
import type { Data } from "../composer/preset-data";
import { Labelled } from "./parts";

const NUMBERS = [
  ["num_inference_steps", "Steps"],
  ["guidance_scale", "Guidance"],
] as const;

/** A preset's prompt, model and settings, under Radiance's own names as the composer saves them; a field left empty is left out. */
export function PresetFields(props: { data: Data; set: (patch: Partial<Data>) => void }) {
  const models = useModels();
  const kind = () => props.data.kind ?? "image";
  const choices = () => [
    ...(models.data ?? [])
      .filter((m) => m.capabilities.kind === kind())
      .map((m) => ({ value: m.id, label: m.name })),
    ...(props.data.model && !models.data?.some((m) => m.id === props.data.model)
      ? [{ value: props.data.model, label: props.data.model }]
      : []),
  ];
  return (
    <>
      <TextArea
        label="Prompt"
        value={props.data.prompt ?? ""}
        onChange={(prompt) => props.set({ prompt: prompt || undefined })}
        rows={4}
        class="text-base md:text-sm"
      />
      <TextArea
        label="Negative Prompt"
        value={props.data.negative_prompt ?? ""}
        onChange={(v) => props.set({ negative_prompt: v || undefined })}
        rows={2}
        class="text-base md:text-sm"
      />
      <Labelled label="Model">
        <Select
          label="Model"
          value={props.data.model ?? ""}
          options={[{ value: "", label: "Keep the Composer's" }, ...choices()]}
          onChange={(model) => props.set({ model: model || undefined })}
        />
      </Labelled>
      <div class="grid gap-3 sm:grid-cols-3">
        <TextField
          label="Size"
          placeholder="Keep the Composer's"
          value={props.data.size ?? ""}
          onChange={(size) => props.set({ size: size.trim() || undefined })}
        />
        <For each={NUMBERS}>
          {([key, label]) => (
            <TextField
              label={label}
              inputmode="numeric"
              placeholder="Keep the Composer's"
              value={String(props.data[key] ?? "")}
              onChange={(v) => props.set({ [key]: v.trim() === "" ? undefined : Number(v) })}
            />
          )}
        </For>
      </div>
    </>
  );
}
