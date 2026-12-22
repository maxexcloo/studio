import { Columns2, Dices } from "lucide";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { useLoras } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { Select } from "../../ui/select";
import { Stepper } from "../../ui/stepper";
import { TextArea } from "../../ui/text-field";
import { maxVariants, strengthSweep, variantCount } from "./compare";
import { LoraAxis } from "./compare-lora";
import { draft, updateDraft, type Compare } from "./draft";
import { ModelList } from "./model-list";
import { PickerSwitch } from "./picker";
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
  const loras = useLoras(() => current()?.id);
  const fits = () => loras.data && new Map(loras.data.map((l) => [l.name, l]));
  // A phone's sheet shows the LoRAs to choose from or their strengths.
  const [adding, setAdding] = createSignal(true);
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
      // The enabled stack, as far as the model takes it.
      lora: () => ({
        axis,
        values: [],
        loras: draft()
          .loras.filter((l) => l.enabled && (!fits() || fits()!.has(l.name)))
          .map((l) => ({
            name: l.name,
            strengths: strengthSweep(fits()?.get(l.name)?.range),
            triggers: l.triggers,
          })),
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
      text={c() ? `Compare · ${variantCount(c()!)}` : "Compare"}
      wide={c()?.axis === "lora"}
      actions={
        <Show when={c()?.axis === "lora"}>
          <PickerSwitch
            adding={adding()}
            onChange={setAdding}
            noun="LoRAs"
            title="Strengths"
            count={c()?.loras?.length ?? 0}
          />
        </Show>
      }
    >
      {() => (
        <div class={c()?.axis === "lora" ? "flex min-h-0 flex-1 flex-col gap-3" : "space-y-3"}>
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
            <ModelList list={list()} chosen={c()!.values} onPick={(p) => toggle(p.id)} />
          </Show>
          <Show when={c()?.axis === "seed"}>
            <div class="flex items-center justify-between gap-2">
              <Stepper
                label="Seeds"
                value={c()!.values.length}
                onChange={(n) => set({ values: seeds(n) })}
                min={2}
                max={maxVariants}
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
            <LoraAxis
              c={c()!}
              set={set}
              loras={loras.data ?? []}
              loading={loras.isPending}
              adding={adding()}
            />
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
              {c()!.axis === "lora" && !c()!.loras?.length
                ? "Choose a LoRA to compare."
                : variantCount(c()!) < 2
                  ? "Pick at least two to compare."
                  : `${variantCount(c()!)} runs open side by side in Compare.`}
            </p>
          </Show>
        </div>
      )}
    </PickerChip>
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
