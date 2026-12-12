import { For, Match, Show, Switch } from "solid-js";

import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { TextArea, TextField } from "../../ui/text-field";
import { SECTIONS } from "../composer/phrases";
import { PersonFields } from "../people/person-fields";
import { ModelFields } from "./model-fields";
import type { RecordData } from "./parts";

const TYPES = [
  { value: "improve", label: "Improve Prompt" },
  { value: "animate", label: "Animate" },
  { value: "change", label: "Edit & Recreate" },
];
const SHOWN = [
  { value: "both", label: "Edit & Recreate" },
  { value: "edit", label: "Edit" },
  { value: "recreate", label: "Recreate" },
];
const ROLES = ["Character", "Concept", "Enhancer", "Pose", "Speed", "Style"].map((label) => ({
  value: label.toLowerCase(),
  label,
}));
const NONE = "";

const Labelled = (props: { label: string; children: import("@solidjs/web").JSX.Element }) => (
  <div class="space-y-1.5">
    <p class="label">{props.label}</p>
    {props.children}
  </div>
);
const Text = (props: { label: string; value?: string; onChange: (v: string) => void }) => (
  <Labelled label={props.label}>
    <TextArea
      label={props.label}
      value={props.value ?? ""}
      onChange={props.onChange}
      rows={4}
      class="text-base md:text-sm"
    />
  </Labelled>
);
const words = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Each record kind's own form, between Description and Advanced JSON; a field left empty is removed. */
export function Fields(props: {
  id: string;
  kind: string;
  data: RecordData;
  set: (patch: Partial<RecordData>) => void;
  onName: (name: string) => void;
}) {
  const d = () => props.data;
  const kind = () => d().kind ?? "improve";
  return (
    <Switch>
      <Match when={props.kind === "styles"}>
        <Labelled label="Template Type">
          <Segmented
            label="Template Type"
            value={kind()}
            options={TYPES}
            onChange={(v) => props.set({ kind: v, actions: undefined })}
          />
        </Labelled>
        <Show when={kind() === "change"}>
          <Labelled label="Show In">
            <Segmented
              label="Show In"
              value={d().actions?.length === 1 ? d().actions![0] : "both"}
              options={SHOWN}
              onChange={(v) => props.set({ actions: v === "both" ? undefined : [v] })}
            />
          </Labelled>
        </Show>
        <Show when={kind() === "animate"}>
          <SwitchRow
            label="Modifier"
            hint="Applies alongside the chosen theme."
            checked={d().modifier === true}
            onChange={(on) => props.set({ modifier: on || undefined })}
          />
        </Show>
        <Text
          label="Instruction"
          value={d().instruction}
          onChange={(instruction) => props.set({ instruction })}
        />
      </Match>
      <Match when={props.kind === "guides"}>
        <Text
          label="Instruction"
          value={d().instruction}
          onChange={(instruction) => props.set({ instruction })}
        />
      </Match>
      <Match when={props.kind === "loras"}>
        <TextField
          label="Family"
          value={d().family ?? ""}
          onChange={(family) => props.set({ family: family || undefined })}
        />
        <TextField
          label="Base Model"
          value={d().base ?? ""}
          onChange={(base) => props.set({ base: base || undefined })}
        />
        <Labelled label="Role">
          <Select
            label="Role"
            value={d().role ?? NONE}
            options={[{ value: NONE, label: "From Its Name" }, ...ROLES]}
            onChange={(role) => props.set({ role: role || undefined })}
          />
        </Labelled>
        <SwitchRow
          label="Hidden"
          hint="Left out of LoRA pickers, chats and Dream; stacks that have it still run it."
          checked={d().hidden === true}
          onChange={(on) => props.set({ hidden: on || undefined })}
        />
        <TextField
          label="Trigger Words"
          placeholder="Comma-separated"
          value={(d().triggers ?? []).join(", ")}
          onChange={(v) => props.set({ triggers: words(v) })}
        />
        <Slider
          label="Default Strength"
          value={d().strength ?? 0.8}
          min={0}
          max={1.5}
          step={0.05}
          format={(v) => v.toFixed(2)}
          onChange={(strength) => props.set({ strength })}
        />
        <TextField
          label="Tags"
          placeholder="Comma-separated"
          value={(d().tags ?? []).join(", ")}
          onChange={(v) => props.set({ tags: words(v) })}
        />
        <Text
          label="Guidance"
          value={d().guidance}
          onChange={(guidance) => props.set({ guidance: guidance || undefined })}
        />
        <Text
          label="Note"
          value={d().note}
          onChange={(note) => props.set({ note: note || undefined })}
        />
        <TextField
          label="Source"
          placeholder="https://"
          value={d().source ?? ""}
          onChange={(source) => props.set({ source: source || undefined })}
        />
      </Match>
      <Match when={props.kind === "models"}>
        <ModelFields id={props.id} data={d()} set={props.set} />
      </Match>
      <Match when={props.kind === "phrases"}>
        <Labelled label="Section">
          <Select
            label="Section"
            value={d().section ?? ""}
            options={SECTIONS.map((s) => ({ value: s.id, label: s.name }))}
            onChange={(section) => props.set({ section })}
          />
        </Labelled>
        <TextField
          label="Phrase"
          placeholder="What the prompt gets"
          value={d().phrase ?? ""}
          onChange={(phrase) => props.set({ phrase })}
        />
      </Match>
      <Match when={props.kind === "packs"}>
        <For each={SECTIONS}>
          {(s) => (
            <TextField
              label={s.name}
              placeholder="Leave as it is"
              value={d().phrases?.[s.id] ?? ""}
              onChange={(v) => {
                const { [s.id]: _, ...rest } = d().phrases ?? {};
                props.set({ phrases: v ? { ...rest, [s.id]: v } : rest });
              }}
            />
          )}
        </For>
      </Match>
      <Match when={props.kind === "people"}>
        <PersonFields
          images={d().referenceIds ?? []}
          onChange={(referenceIds) => props.set({ referenceIds })}
          onName={props.onName}
        />
      </Match>
    </Switch>
  );
}
