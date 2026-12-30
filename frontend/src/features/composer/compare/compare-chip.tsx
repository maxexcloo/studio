import { Columns2, Dices } from "lucide";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { persisted } from "../../../lib/saved/persisted";
import { useMe } from "../../../queries/account/settings";
import { useLoras } from "../../../queries/library/library";
import { Button } from "../../../ui/buttons/button";
import { Select } from "../../../ui/fields/select";
import { Stepper } from "../../../ui/fields/stepper";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextArea } from "../../../ui/fields/text-field";
import { Icon } from "../../../ui/marks/icon";
import { Choice, PickerChip } from "../../../ui/pickers/picker-chip";
import { PickerSwitch } from "../../../ui/pickers/picker-columns";
import { ModelList } from "../../models/model-list";
import { dimensions, tiers } from "../../models/profile";
import { useCurrent } from "../draft/current";
import { draft, randomSeed, updateDraft, type Compare } from "../draft/draft";
import { strengthSweep, variantCount } from "./compare";
import { LoraAxis } from "./compare-lora";

// Off, then A–Z.
const AXES: Record<string, Compare["axis"] | ""> = {
  Off: "",
  LoRA: "lora",
  Model: "model",
  Prompt: "prompt",
  "Prompt & Model": "matrix",
  Resolution: "size",
  Seed: "seed",
};
const seeds = (n: number) => Array.from({ length: n }, () => String(randomSeed()));
// The choices last made on each axis, which start the next comparison; prompts stay in the draft.
const [last, saveLast] = persisted("compare-setup", {
  models: [] as string[],
  sizes: [] as string[],
  seeds: 4,
  loras: [] as NonNullable<Compare["loras"]>,
  without: false,
  mix: false,
});

/**
 * The Compare chip (images): one setting varies across a set of runs that open side by side. Its
 * popup takes the size of what varies: the LoRAs picker's, split as that is, the model picker's, or
 * just its controls.
 */
export function CompareChip() {
  const c = () => draft().compare;
  // A phone's sheet shows a LoRA comparison's choices or their strengths.
  const [adding, setAdding] = createSignal(true, { ownedWrite: true });
  return (
    <PickerChip
      label="Compare"
      panel
      icon={<Icon of={Columns2} />}
      active={!!c()}
      text={c() ? `Compare · ${variantCount(c()!)}` : "Compare"}
      wide={c()?.axis === "lora"}
      tall={c()?.axis === "model" || c()?.axis === "matrix"}
      actions={
        <Show when={c()?.axis === "lora"}>
          <PickerSwitch
            adding={adding()}
            onChange={setAdding}
            noun="LoRAs"
            title="Strengths"
            count={c()!.loras?.length ?? 0}
          />
        </Show>
      }
    >
      {() => {
        setAdding(true);
        return <CompareBody adding={adding()} />;
      }}
    </PickerChip>
  );
}

function CompareBody(props: { adding: boolean }) {
  const me = useMe();
  const { list, current } = useCurrent();
  const allowLoras = () => me.data?.access.features?.loras !== false;
  const c = () => draft().compare;
  const loraAxis = () => c()?.axis === "lora" && allowLoras();
  const all = useLoras(undefined, loraAxis),
    loras = useLoras(() => current()?.id, loraAxis);
  // Compare runs images only. Sizes are remembered by name, since their pixels follow the aspect.
  const sizes = () =>
    tiers("image", current()?.caps).map((t) => {
      const d = dimensions(draft().aspect, t.pixels, current()?.caps);
      return { name: t.name, label: d.label, value: `${d.w}x${d.h}` };
    });
  const set = (patch: Partial<Compare>) => {
    const next = { ...c()!, ...patch };
    updateDraft({ compare: next });
    const remember: Partial<Record<Compare["axis"], () => void>> = {
      model: () => saveLast({ models: next.values }),
      matrix: () => saveLast({ models: next.models ?? [] }),
      seed: () => saveLast({ seeds: next.values.length }),
      lora: () => saveLast({ loras: next.loras ?? [], without: !!next.without, mix: !!next.mix }),
      size: () =>
        saveLast({
          sizes: sizes()
            .filter((t) => next.values.includes(t.value))
            .map((t) => t.name),
        }),
    };
    remember[next.axis]?.();
  };
  const flip = (all: string[], v: string) =>
    all.includes(v) ? all.filter((x) => x !== v) : [...all, v];
  const toggle = (v: string) => set({ values: flip(c()!.values, v) });
  const start = (name: string) => {
    const axis = AXES[name];
    if (!axis) return updateDraft({ compare: null });
    // What was last chosen, as far as the model still offers it.
    const models = last.models.filter((id) => list().some((p) => p.id === id));
    const compared = last.loras
      .filter((l) => !loras.data || loras.data.some((x) => x.name === l.name))
      .map((l) => ({ name: l.name, values: [...l.values] }));
    const first: Record<Compare["axis"], () => Compare> = {
      model: () => ({ axis, values: models.length ? models : current() ? [current()!.id] : [] }),
      matrix: () => ({
        axis,
        values: draft().prompt ? [draft().prompt] : [],
        models: models.length ? models : current() ? [current()!.id] : [],
        count: 4,
        scout: true,
      }),
      seed: () => ({ axis, values: seeds(last.seeds) }),
      // The LoRAs last compared, else the enabled stack.
      lora: () => ({
        axis,
        values: [],
        loras: compared.length
          ? compared
          : draft()
              .loras.filter((l) => l.enabled)
              .map((l) => ({
                name: l.name,
                values: strengthSweep(loras.data?.find((x) => x.name === l.name)?.range),
              })),
        without: last.without,
        mix: last.mix,
      }),
      prompt: () => ({ axis, values: draft().prompt ? [draft().prompt] : [] }),
      size: () => ({
        axis,
        values: sizes()
          .filter((t) => last.sizes.includes(t.name))
          .map((t) => t.value),
      }),
    };
    updateDraft({ compare: first[axis]() });
  };
  const axisName = () => Object.keys(AXES).find((k) => AXES[k] === (c()?.axis ?? "")) ?? "Off";
  // Only what the model can vary, and the axis already chosen.
  const axes = () =>
    Object.keys(AXES).filter(
      (k) =>
        k === axisName() ||
        (AXES[k] === "lora"
          ? !!current()?.caps.loras && allowLoras()
          : AXES[k] !== "size" || (!current()?.cloud && sizes().length > 1)),
    );
  const vary = () => (
    <div class="flex shrink-0 items-center justify-between gap-3">
      <span class="text-sm">Vary</span>
      <Select
        hideLabel
        label="Vary"
        value={axisName()}
        options={axes()}
        onChange={start}
        class="w-40"
      />
    </div>
  );
  return (
    <Show
      when={c()?.axis === "lora"}
      fallback={
        <div class="flex flex-1 flex-col gap-3">
          {vary()}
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
                max={100}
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
          <Show when={c()?.axis === "prompt"}>
            <PromptsField values={c()!.values} onChange={(values) => set({ values })} />
          </Show>
          <Show when={c()?.axis === "matrix"}>
            <PromptsField values={c()!.values} onChange={(values) => set({ values })} />
            <div class="shrink-0">
              <Stepper
                label="Images Each"
                value={c()!.count ?? 1}
                onChange={(count) => set({ count })}
                min={1}
                max={100}
              />
              <SwitchRow
                label="Scout First"
                hint="Makes two images on each model, then waits for you to choose which continue."
                checked={!!c()!.scout}
                onChange={(scout) => set({ scout })}
              />
            </div>
            <ModelList
              list={list()}
              chosen={c()!.models}
              onPick={(p) => set({ models: flip(c()!.models ?? [], p.id) })}
            />
          </Show>
          <Show when={c()?.axis === "size"}>
            <div class="-mx-3">
              <For each={sizes()} keyed={(t) => t.name}>
                {(t) => (
                  <Choice
                    toggle
                    on={c()!.values.includes(t().value)}
                    onClick={() => toggle(t().value)}
                    hint={t().label}
                  >
                    {t().name}
                  </Choice>
                )}
              </For>
            </div>
          </Show>
        </div>
      }
    >
      <LoraAxis
        c={c()!}
        set={set}
        all={all.data ?? []}
        usable={(name) => !loras.data || loras.data.some((l) => l.name === name)}
        loading={all.isPending}
        adding={props.adding}
        head={vary()}
      />
    </Show>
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
      hideLabel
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
