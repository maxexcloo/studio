import { Columns2, Dices } from "lucide";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { useLoraTitle } from "../../queries/library";
import { Button } from "../../ui/button";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { byFamily } from "../../ui/menu-items";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { Select } from "../../ui/select";
import { Stepper } from "../../ui/stepper";
import { SwitchRow } from "../../ui/switch";
import { TextArea, TextField } from "../../ui/text-field";
import { variantCount } from "./compare";
import { draft, updateDraft, type Compare } from "./draft";
import { dimensions, tiers } from "./profile";
import { useCurrent } from "./submit";

// Off, then A–Z.
const AXES: Record<string, Compare["axis"] | ""> = {
  Off: "",
  LoRA: "lora",
  Model: "model",
  Prompt: "prompt",
  Resolution: "size",
  Seed: "seed",
};
const seeds = (n: number) =>
  Array.from({ length: n }, () => String(Math.floor(Math.random() * 4e9)));

/** The Compare chip (images): one setting varies across a set of runs that open side by side. */
export function CompareChip() {
  const { list, current } = useCurrent();
  const titleOf = useLoraTitle();
  const c = () => draft().compare;
  const set = (patch: Partial<Compare>) => updateDraft({ compare: { ...c()!, ...patch } });
  const toggle = (v: string) =>
    set({
      values: c()!.values.includes(v) ? c()!.values.filter((x) => x !== v) : [...c()!.values, v],
    });
  const start = (name: string) => {
    const axis = AXES[name];
    if (!axis) return updateDraft({ compare: null });
    const first: Record<Compare["axis"], () => Compare> = {
      model: () => ({ axis, values: [current()!.id] }),
      seed: () => ({ axis, values: seeds(4) }),
      lora: () => ({
        axis,
        lora: draft().loras[0]?.name,
        values: ["0.4", "0.7", "1"],
      }),
      prompt: () => ({ axis, values: draft().prompt ? [draft().prompt] : [] }),
      size: () => ({ axis, values: [] }),
    };
    updateDraft({ compare: first[axis]() });
  };
  const axisName = () => Object.keys(AXES).find((k) => AXES[k] === (c()?.axis ?? "")) ?? "Off";
  return (
    <PickerChip
      label="Compare"
      panel
      icon={<Icon of={Columns2} />}
      active={!!c()}
      text={c() ? `Compare · ${variantCount(c()!, draft())}` : "Compare"}
    >
      {() => (
        <div class="space-y-3">
          <div class="flex items-center justify-between gap-3">
            <span class="text-sm">Vary</span>
            <Select
              label="Vary"
              value={axisName()}
              options={Object.keys(AXES)}
              onChange={start}
              class="w-40"
            />
          </div>
          <Show when={c()?.axis === "model"}>
            <div class="-mx-3">
              <For each={byFamily(list(), (p) => p)} keyed={(p) => p.id}>
                {(p) => (
                  <>
                    <Show when={p().section}>
                      <p class="px-3 pt-2 pb-1 text-xs text-muted">{p().section}</p>
                    </Show>
                    <Choice on={c()!.values.includes(p().id)} onClick={() => toggle(p().id)}>
                      {p().name}
                    </Choice>
                  </>
                )}
              </For>
            </div>
          </Show>
          <Show when={c()?.axis === "seed"}>
            <div class="flex items-center justify-between gap-2">
              <Stepper
                label="Seeds"
                value={c()!.values.length}
                onChange={(n) => set({ values: seeds(n) })}
                min={2}
                max={8}
              />
              <Button
                variant="ghost"
                label="New Seeds"
                onClick={() => set({ values: seeds(c()!.values.length) })}
              >
                <Icon of={Dices} />
              </Button>
            </div>
          </Show>
          <Show when={c()?.axis === "lora"}>
            <Show
              when={draft().loras.length}
              fallback={
                <p class="text-sm text-muted">Add a LoRA first, then compare its strengths.</p>
              }
            >
              <Show when={draft().loras.filter((l) => l.enabled).length > 1}>
                <SwitchRow
                  label="Mix Selected LoRAs"
                  hint="Run every combination of the strengths."
                  checked={!!c()!.mix}
                  onChange={(mix) => set({ mix })}
                />
              </Show>
              <Show when={!c()!.mix}>
                <Labelled label="LoRA">
                  <Select
                    label="LoRA"
                    value={c()!.lora ?? draft().loras[0].name}
                    options={draft().loras.map((l) => ({ value: l.name, label: titleOf(l.name) }))}
                    onChange={(lora) => set({ lora })}
                  />
                </Labelled>
              </Show>
              <StrengthsField values={c()!.values} onChange={(values) => set({ values })} />
              <SwitchRow
                label="Include Without"
                hint="Adds a run with the LoRA off."
                checked={c()!.values.includes("0")}
                onChange={(on) =>
                  set({
                    values: on ? ["0", ...c()!.values] : c()!.values.filter((v) => v !== "0"),
                  })
                }
              />
            </Show>
          </Show>
          <Show when={c()?.axis === "prompt"}>
            <PromptsField values={c()!.values} onChange={(values) => set({ values })} />
            <p class="text-xs text-muted">One prompt per line.</p>
          </Show>
          <Show when={c()?.axis === "size"}>
            <div class="-mx-3">
              {/* Compare runs images only. */}
              <For each={tiers("image", current()?.caps)}>
                {(t) => {
                  const d = () => dimensions(draft().aspect, t.pixels, current()?.caps);
                  const v = () => `${d().w}x${d().h}`;
                  return (
                    <Choice
                      on={c()!.values.includes(v())}
                      onClick={() => toggle(v())}
                      hint={d().label}
                    >
                      {t.name}
                    </Choice>
                  );
                }}
              </For>
            </div>
          </Show>
          <Show when={c()}>
            <p class="text-xs text-muted">
              {variantCount(c()!, draft()) < 2
                ? "Pick at least two to compare."
                : `${variantCount(c()!, draft())} runs open side by side in Compare.`}
            </p>
          </Show>
        </div>
      )}
    </PickerChip>
  );
}

const parseStrengths = (s: string) =>
  s.split(/[,\s]+/).filter((v) => v && !Number.isNaN(Number(v)) && v !== "0");

/** Strengths held as typed so commas, spaces and a leading "0" stay while editing. */
function StrengthsField(props: { values: string[]; onChange: (values: string[]) => void }) {
  const format = (v: string[]) => v.filter((x) => x !== "0").join(", ");
  const [text, setText] = createSignal(untrack(() => format(props.values)));
  createEffect(
    () => format(props.values),
    (next) => {
      if (parseStrengths(untrack(text)).join(", ") !== next) setText(next);
    },
  );
  return (
    <TextField
      label="Strengths"
      value={text()}
      onChange={(s) => {
        setText(s);
        props.onChange([...(props.values.includes("0") ? ["0"] : []), ...parseStrengths(s)]);
      }}
      placeholder="0.4, 0.7, 1"
    />
  );
}

const parsePrompts = (t: string) => t.split("\n").filter((l) => l.trim());

/** Prompts held as typed so pressing Enter starts a new line instead of being stripped away. */
function PromptsField(props: { values: string[]; onChange: (values: string[]) => void }) {
  const [text, setText] = createSignal(untrack(() => props.values.join("\n")));
  createEffect(
    () => props.values.join("\n"),
    (next) => {
      if (parsePrompts(untrack(text)).join("\n") !== next) setText(next);
    },
  );
  return (
    <TextArea
      label="Prompts"
      value={text()}
      onChange={(t) => {
        setText(t);
        props.onChange(parsePrompts(t));
      }}
      placeholder="One prompt per line"
      rows={4}
    />
  );
}
