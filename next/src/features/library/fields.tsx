import { Match, Switch } from "solid-js";

import { modelName, useModels } from "../../queries/models";
import { Chips } from "../../ui/chips";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { TextArea, TextField } from "../../ui/text-field";
import { PersonFields } from "../people/person-fields";
import type { RecordData } from "./parts";

const TYPES: [string, string][] = [
  ["improve", "Improve Prompt"],
  ["animate", "Animate"],
  ["edit", "Edit & Recreate"],
];
const PARTS: [string, string][] = [
  ["model", "Model"],
  ["aspect", "Aspect"],
  ["settings", "Settings"],
  ["loras", "LoRAs"],
  ["length", "Length"],
  ["references", "References"],
];
const label = (pairs: [string, string][], v?: string) =>
  pairs.find(([k]) => k === v)?.[1] ?? pairs[0][1];
const keysOf = (pairs: [string, string][], labels: string[]) =>
  pairs.filter(([, l]) => labels.includes(l)).map(([k]) => k);
const Text = (props: { label: string; value?: string; onChange: (v: string) => void }) => (
  <div class="space-y-1.5">
    <p class="label">{props.label}</p>
    <TextArea
      label={props.label}
      value={props.value ?? ""}
      onChange={props.onChange}
      rows={3}
      class="text-base md:text-sm"
    />
  </div>
);

/** Each record kind's own form, between Description and Advanced JSON. */
export function Fields(props: {
  kind: string;
  data: RecordData;
  set: (patch: Partial<RecordData>) => void;
  onName: (name: string) => void;
}) {
  const models = useModels();
  const names = () => (models.data ?? []).map((m) => modelName(models.data, m.id));
  const idOf = (name: string) =>
    models.data?.find((m) => modelName(models.data, m.id) === name)?.id ?? name;
  return (
    <Switch>
      <Match when={props.kind === "prompt"}>
        <Text label="Prompt" value={props.data.text} onChange={(text) => props.set({ text })} />
      </Match>
      <Match when={props.kind === "template"}>
        <div class="space-y-1.5">
          <p class="label">Type</p>
          <Select
            label="Type"
            value={label(TYPES, props.data.type)}
            options={TYPES.map(([, l]) => l)}
            onChange={(l) => props.set({ type: keysOf(TYPES, [l])[0] })}
          />
        </div>
        <TextField
          label="Modifier"
          placeholder="Light"
          value={props.data.group ?? ""}
          onChange={(group) => props.set({ group })}
        />
        <div class="space-y-1.5">
          <p class="label">Show In</p>
          <Chips
            label="Show in"
            options={["Images", "Videos"]}
            value={props.data.showIn ?? []}
            onChange={(showIn) => props.set({ showIn })}
          />
        </div>
        <Text
          label="Instruction"
          value={props.data.instruction}
          onChange={(instruction) => props.set({ instruction })}
        />
        <SwitchRow
          label="Enabled"
          hint={`Used by ${props.data.usedBy ?? 0} results`}
          checked={props.data.enabled ?? true}
          onChange={(enabled) => props.set({ enabled })}
        />
      </Match>
      <Match when={props.kind === "preset"}>
        <Segmented
          label="Output"
          value={props.data.output ?? "image"}
          onChange={(output) => props.set({ output })}
          options={[
            { value: "image", label: "Image" },
            { value: "video", label: "Video" },
          ]}
        />
        <div class="space-y-1.5">
          <p class="label">Model</p>
          <Select
            label="Model"
            value={props.data.model ? modelName(models.data, props.data.model) : (names()[0] ?? "")}
            options={names()}
            onChange={(n) => props.set({ model: idOf(n) })}
          />
        </div>
        <div class="space-y-1.5">
          <p class="label">Holds</p>
          <Chips
            label="Holds"
            options={PARTS.map(([, l]) => l)}
            value={PARTS.filter(([k]) => props.data.parts?.includes(k)).map(([, l]) => l)}
            onChange={(ls) => props.set({ parts: keysOf(PARTS, ls) })}
          />
        </div>
      </Match>
      <Match when={props.kind === "guide"}>
        <Text label="Guide" value={props.data.text} onChange={(text) => props.set({ text })} />
        <div class="space-y-1.5">
          <p class="label">Used By</p>
          <Chips
            label="Used by models"
            options={names()}
            value={(props.data.models ?? []).map((id) => modelName(models.data, id))}
            onChange={(ns) => props.set({ models: ns.map(idOf) })}
          />
        </div>
      </Match>
      <Match when={props.kind === "lora"}>
        <TextField
          label="Family"
          value={props.data.family ?? ""}
          onChange={(family) => props.set({ family })}
        />
        <TextField
          label="Triggers"
          placeholder="Comma-separated"
          value={(props.data.triggers ?? []).join(", ")}
          onChange={(t) =>
            props.set({
              triggers: t
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            })
          }
        />
        <Slider
          label="Strength"
          value={props.data.strength ?? 0.8}
          min={0}
          max={1.5}
          step={0.05}
          format={(v) => v.toFixed(2)}
          onChange={(strength) => props.set({ strength })}
        />
      </Match>
      <Match when={props.kind === "person"}>
        <PersonFields
          images={props.data.images ?? []}
          onChange={(images) => props.set({ images })}
          onName={props.onName}
        />
      </Match>
    </Switch>
  );
}
