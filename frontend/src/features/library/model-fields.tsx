import { For, Show } from "solid-js";

import { useModels } from "../../queries/models";
import { Select } from "../../ui/select";
import { TextArea, TextField } from "../../ui/text-field";
import type { RecordData } from "./parts";

type Defaults = Record<string, string | number | undefined>;
const FORMATS = [
  { value: "", label: "Default" },
  { value: "png", label: "PNG" },
  { value: "jpeg", label: "JPEG" },
  { value: "webp", label: "WebP" },
];
const TEXT = [
  ["size", "Size", "1024x1024"],
  ["sampler", "Sampler", "Default"],
  ["scheduler", "Scheduler", "Default"],
  ["quality", "Quality", "Default"],
] as const;
const NUMBERS = [
  ["num_inference_steps", "Steps"],
  ["guidance_scale", "Guidance"],
  ["true_cfg_scale", "True CFG"],
  ["seed", "Seed"],
] as const;

/** A model record: the family its LoRAs and guide follow, and the request defaults Studio applies; Radiance's own stay where a field is empty. */
export function ModelFields(props: {
  id: string;
  data: RecordData;
  set: (patch: Partial<RecordData>) => void;
}) {
  const defaults = () => (props.data.defaults ?? {}) as Defaults;
  const put = (key: string, value: string | number | undefined) => {
    const next = { ...defaults(), [key]: value };
    if (value === undefined || value === "") delete next[key];
    props.set({
      defaults: Object.keys(next).length ? (next as RecordData["defaults"]) : undefined,
    });
  };
  const number = (key: string, v: string) => put(key, v.trim() === "" ? undefined : Number(v));
  const chat = () => props.data.kind === "chat";
  const models = useModels();
  const caps = () => models.data?.find((m) => m.id === props.id)?.capabilities;
  return (
    <>
      <TextField
        label="Family"
        value={props.data.family ?? ""}
        onChange={(family) => props.set({ family: family.trim() || undefined })}
      />
      <p class="-mt-3 text-xs text-muted">The family its LoRAs and guide are chosen for.</p>
      <Show
        when={!chat()}
        fallback={<p class="text-sm text-muted">Chat models take no generation defaults.</p>}
      >
        <div class="space-y-3">
          <p class="label">Generation Defaults</p>
          <div class="grid gap-3 sm:grid-cols-2">
            <For each={TEXT}>
              {([key, label, placeholder]) => (
                <TextField
                  label={label}
                  placeholder={placeholder}
                  value={String(defaults()[key] ?? "")}
                  onChange={(v) => put(key, v.trim())}
                />
              )}
            </For>
            <For each={NUMBERS}>
              {([key, label]) => (
                <TextField
                  label={label}
                  inputmode="numeric"
                  placeholder={
                    key === "num_inference_steps" ? String(caps()?.defaultSteps ?? "") : undefined
                  }
                  readOnly={key === "num_inference_steps" && !!caps()?.fixedSteps}
                  value={
                    key === "num_inference_steps" && caps()?.fixedSteps
                      ? String(caps()!.fixedSteps)
                      : String(defaults()[key] ?? "")
                  }
                  onChange={(v) => number(key, v)}
                />
              )}
            </For>
            <TextField
              label={props.data.kind === "video" ? "Seconds" : "Images"}
              inputmode="numeric"
              value={String(defaults()[props.data.kind === "video" ? "seconds" : "n"] ?? "")}
              onChange={(v) => number(props.data.kind === "video" ? "seconds" : "n", v)}
            />
            <Show when={props.data.kind !== "video"}>
              <Select
                label="Format"
                value={String(defaults().output_format ?? "")}
                options={FORMATS}
                onChange={(v) => put("output_format", v)}
              />
            </Show>
          </div>
          <TextArea
            label="Negative Prompt"
            rows={2}
            value={String(defaults().negative_prompt ?? "")}
            onChange={(v) => put("negative_prompt", v.trim())}
          />
        </div>
      </Show>
    </>
  );
}
