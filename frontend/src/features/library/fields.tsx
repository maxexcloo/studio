import { createEffect, createSignal, For, Match, Show, Switch, untrack } from "solid-js";

import type { LibraryTemplateGroup } from "../../api/types.gen";
import { loraStrength } from "../../data/models";
import { words } from "../../lib/format";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Labelled } from "../../ui/group";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { TextArea, TextField } from "../../ui/text-field";
import { LocalFallback, useCloudKind } from "./cloud-fields";
import { ModelFields } from "./model-fields";
import { type RecordData } from "./parts";

export const TYPES = [
  { value: "animate", label: "Animate" },
  { value: "change", label: "Edit & Recreate" },
  { value: "improve", label: "Improve Prompt" },
];
/** The types on offer: Animate always, Edit & Recreate while Chat or Dream uses them, Improve Prompt with Chat. */
export const typesFor = (plugin: (id: string) => boolean) =>
  TYPES.filter(
    (t) => t.value === "animate" || plugin("chat") || (t.value === "change" && plugin("dream")),
  );
const SHOWN = [
  { value: "both", label: "Edit & Recreate" },
  { value: "edit", label: "Edit" },
  { value: "recreate", label: "Recreate" },
];
/** The folders each type of template sits in, as Studio takes them. */
const FOLDERS: Record<string, LibraryTemplateGroup[]> = {
  animate: ["Action & Story", "Camera", "People", "Social & Creative"],
  change: ["Fix", "Outfit & Pose", "Scene", "Social & Creative", "Style"],
};
/** Whether a template still needs a folder: every one but a modifier, an uncensored one or an Improve Prompt one. */
export const needsFolder = (d: RecordData, uncensored: boolean) =>
  !!FOLDERS[d.kind ?? ""] &&
  !d.modifier &&
  !uncensored &&
  !FOLDERS[d.kind!]!.some((f) => f === d.group);
export const ROLES = ["Character", "Concept", "Edit", "Enhancer", "Pose", "Speed", "Style"].map(
  (label) => ({
    value: label.toLowerCase(),
    label,
  }),
);
/** What each role means to a stack: one LoRA of a kind that does the same job, and when a character joins. */
const ABOUT_ROLE: Record<string, string> = {
  character: "Used when the prompt names it.",
  concept: "Any number per stack.",
  edit: "For edits and outpainting only.",
  enhancer: "Adds detail; one per stack.",
  pose: "Sets a pose; one per stack.",
  speed: "Cuts steps; one per stack.",
  style: "Sets the look; one per stack.",
};
const NONE = "";

const Text = (props: {
  label: string;
  hint?: string;
  value?: string;
  onChange: (v: string) => void;
}) => (
  <Labelled label={props.label}>
    <TextArea
      hideLabel
      label={props.label}
      value={props.value ?? ""}
      onChange={props.onChange}
      rows={4}
    />
    <Show when={props.hint}>
      <p class="text-xs text-muted">{props.hint}</p>
    </Show>
  </Labelled>
);
const FOR_MODEL = "Written for the text model, in American English.";
const NEGATIVE = "Added to a job's negative prompt when used, in American English.";

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Comma-separated words held as typed so commas and spaces stay while editing. */
function CommaField(props: {
  label: string;
  values?: string[];
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = createSignal(untrack(() => (props.values ?? []).join(", ")));
  createEffect(
    () => (props.values ?? []).join(", "),
    (next) => {
      if (words(untrack(text), ",").join(", ") !== next) setText(next);
    },
  );
  return (
    <TextField
      label={props.label}
      placeholder="Comma-separated"
      value={text()}
      onChange={(v) => {
        setText(v);
        props.onChange(words(v, ","));
      }}
    />
  );
}

/** The strengths a LoRA suits; held as typed until both are numbers. */
function StrengthRange(props: {
  range?: number[];
  onChange: (range: number[] | undefined) => void;
}) {
  const [text, setText] = createSignal(
    untrack(() =>
      [props.range?.[0], props.range?.[1]].map((v) => (v === undefined ? "" : String(round2(v)))),
    ),
  );
  const put = (i: number, v: string) => {
    const next = text().with(i, v);
    setText(next);
    const [low, high] = next.map((t) => (t.trim() === "" ? NaN : Number(t)));
    props.onChange(Number.isNaN(low!) || Number.isNaN(high!) ? undefined : [low!, high!]);
  };
  return (
    <div class="grid grid-cols-2 gap-3">
      <For each={["Minimum Strength", "Maximum Strength"]}>
        {(label, i) => (
          <TextField
            label={label}
            placeholder="Default"
            inputmode="numeric"
            value={text()[i()]!}
            onChange={(v) => put(i(), v)}
          />
        )}
      </For>
    </div>
  );
}

/** Each record kind's own form, between Description and Advanced JSON; a field left empty is removed. */
export function Fields(props: {
  id: string;
  kind: string;
  data: RecordData;
  uncensored?: boolean;
  set: (patch: Partial<RecordData>) => void;
}) {
  const me = useMe();
  const cloudKind = useCloudKind();
  const models = useModels();
  // The base models Radiance's cards take LoRAs of, and the record's own.
  const bases = () =>
    [...new Set([...(models.data ?? []).flatMap((m) => m.loraBases ?? []), props.data.base])]
      .filter((b): b is string => !!b)
      .sort();
  const d = () => props.data;
  const kind = () => d().kind ?? "improve";
  const types = () => typesFor((id) => hasPlugin(me, id));
  return (
    <Switch>
      <Match when={props.kind === "styles"}>
        {/* One type leaves nothing to choose. */}
        <Show when={types().length > 1}>
          <Labelled label="Template Type">
            <Segmented
              label="Template Type"
              value={kind()}
              options={types()}
              onChange={(v) =>
                props.set({ kind: v, actions: undefined, dynamic: undefined, group: undefined })
              }
            />
          </Labelled>
        </Show>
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
            hint="Applies alongside the chosen template."
            checked={d().modifier === true}
            onChange={(on) =>
              props.set({
                modifier: on || undefined,
                ...(on && { dynamic: undefined, group: undefined }),
              })
            }
          />
        </Show>
        <Show when={!d().modifier && FOLDERS[kind()]}>
          {(folders) => (
            <>
              {/* An uncensored one sits under Uncensored, whatever its folder. */}
              <Show when={!props.uncensored}>
                <Labelled label="Folder">
                  <Select
                    hideLabel
                    label="Folder"
                    value={d().group ?? ""}
                    options={[
                      ...(d().group ? [] : [{ value: "", label: "Choose a Folder" }]),
                      ...folders(),
                    ]}
                    onChange={(v) => props.set({ group: v as LibraryTemplateGroup })}
                  />
                </Labelled>
              </Show>
              <SwitchRow
                label="Adapt to Picture"
                hint="Finds its own way to do it with what each picture shows."
                checked={d().dynamic === true}
                onChange={(on) => props.set({ dynamic: on || undefined })}
              />
            </>
          )}
        </Show>
        <Show when={kind() === "improve"}>
          <SwitchRow
            label="Add-On"
            hint="Applies on top of Enhance's level."
            checked={d().modifier === true}
            onChange={(on) => props.set({ modifier: on || undefined })}
          />
        </Show>
        <Text
          label="Instruction"
          hint={FOR_MODEL}
          value={d().instruction}
          onChange={(instruction) => props.set({ instruction })}
        />
      </Match>
      <Match when={props.kind === "guides"}>
        <Text
          label="Instruction"
          hint={FOR_MODEL}
          value={d().instruction}
          onChange={(instruction) => props.set({ instruction })}
        />
        <Text
          label="Negative Prompt"
          hint={NEGATIVE}
          value={d().negative}
          onChange={(negative) => props.set({ negative: negative || undefined })}
        />
      </Match>
      <Match when={props.kind === "loras"}>
        <TextField
          label="Family"
          value={d().family ?? ""}
          onChange={(family) => props.set({ family: family || undefined })}
        />
        <Select
          label="Base Model"
          value={d().base ?? NONE}
          options={[{ value: NONE, label: "None" }, ...bases()]}
          onChange={(base) => props.set({ base: base || undefined })}
        />
        <Select
          label="Role"
          value={d().role ?? NONE}
          options={[
            {
              value: NONE,
              label: "From Its Name",
            },
            ...ROLES.map((r) => ({ ...r, description: ABOUT_ROLE[r.value] })),
          ]}
          onChange={(role) => props.set({ role: role || undefined })}
        />
        <Show when={hasPlugin(me, "dream")}>
          <SwitchRow
            label="Compare as On/Off"
            hint="Dream only compares results with and without it."
            checked={d().compareOnOff ?? d().role === "enhancer"}
            onChange={(on) =>
              props.set({ compareOnOff: on === (d().role === "enhancer") ? undefined : on })
            }
          />
        </Show>
        <SwitchRow
          label="Slider"
          hint="Adds only the word for the side its strength pulls to."
          checked={!!d().slider}
          onChange={(on) => props.set({ slider: on ? { positive: "", negative: "" } : undefined })}
        />
        <Show
          when={d().slider}
          fallback={
            <CommaField
              label="Trigger Words"
              values={d().triggers}
              onChange={(triggers) => props.set({ triggers })}
            />
          }
        >
          {(slider) => (
            <div class="grid grid-cols-2 gap-3">
              <TextField
                label="Positive Word"
                value={slider().positive}
                onChange={(positive) => props.set({ slider: { ...slider(), positive } })}
              />
              <TextField
                label="Negative Word"
                value={slider().negative}
                onChange={(negative) => props.set({ slider: { ...slider(), negative } })}
              />
            </div>
          )}
        </Show>
        <Slider
          label="Default Strength"
          value={round2(loraStrength(d()))}
          min={0}
          max={1.5}
          step={0.05}
          format={(v) => v.toFixed(2)}
          onChange={(strength) => props.set({ strength: round2(strength) })}
        />
        <StrengthRange
          range={d().strengthRange}
          onChange={(strengthRange) => props.set({ strengthRange })}
        />
        <CommaField label="Tags" values={d().tags} onChange={(tags) => props.set({ tags })} />
        <Text
          label="Guidance"
          hint="Advice on using it, which the assistant reads when it looks the LoRA up."
          value={d().guidance}
          onChange={(guidance) => props.set({ guidance: guidance || undefined })}
        />
        <Text
          label="Negative Prompt"
          hint={NEGATIVE}
          value={d().negative}
          onChange={(negative) => props.set({ negative: negative || undefined })}
        />
        <Text
          label="Note"
          hint="Your own note; nothing else uses it."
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
        <Show
          when={cloudKind(props.id)}
          fallback={<ModelFields id={props.id} data={d()} set={props.set} />}
        >
          {(kind) => (
            <LocalFallback
              kind={kind()}
              value={d().fallback}
              onChange={(fallback) => props.set({ fallback })}
            />
          )}
        </Show>
      </Match>
    </Switch>
  );
}
