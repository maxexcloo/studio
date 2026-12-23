import { Columns2, Dices } from "lucide";
import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { persisted } from "../../lib/persisted";
import { useLoras } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { Select } from "../../ui/select";
import { Stepper } from "../../ui/stepper";
import { TextArea } from "../../ui/text-field";
import { maxVariants, strengthSweep, variantCount } from "./compare";
import { LoraAxis } from "./compare-lora";
import { draft, randomSeed, updateDraft, type Compare } from "./draft";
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
 * popup is the LoRAs picker's size, and splits as that does while LoRAs vary.
 */
export function CompareChip() {
  const { list, current } = useCurrent();
  const loras = useLoras(() => current()?.id);
  const c = () => draft().compare;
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
  const toggle = (v: string) =>
    set({
      values: c()!.values.includes(v) ? c()!.values.filter((x) => x !== v) : [...c()!.values, v],
    });
  const start = (name: string) => {
    const axis = AXES[name];
    if (!axis) return updateDraft({ compare: null });
    // What was last chosen, as far as the model still offers it.
    const models = last.models.filter((id) => list().some((p) => p.id === id));
    const compared = last.loras
      .filter((l) => !loras.data || loras.data.some((x) => x.name === l.name))
      .map((l) => ({ name: l.name, values: [...l.values] }));
    const first: Record<Compare["axis"], () => Compare> = {
      model: () => ({ axis, values: models.length ? models : [current()!.id] }),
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
  const vary = () => (
    <div class="flex shrink-0 items-center justify-between gap-3">
      <span class="text-sm">Vary</span>
      <Select
        label="Vary"
        value={axisName()}
        options={Object.keys(AXES)}
        onChange={start}
        class="w-40"
      />
    </div>
  );
  const note = () => (
    <Show when={c()}>
      <p class="text-xs text-muted">
        {c()!.axis === "lora" && !c()!.loras?.length
          ? "Choose a LoRA to compare."
          : variantCount(c()!) < 2
            ? "Pick at least two to compare."
            : `${variantCount(c()!)} runs open side by side in Compare.`}
      </p>
    </Show>
  );
  // A phone's sheet shows a LoRA comparison's choices or their strengths.
  const [adding, setAdding] = createSignal(true, { ownedWrite: true });
  return (
    <PickerChip
      label="Compare"
      panel
      icon={<Icon of={Columns2} />}
      active={!!c()}
      text={c() ? `Compare · ${variantCount(c()!)}` : "Compare"}
      wide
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
        return (
          <Show
            when={c()?.axis === "lora"}
            fallback={
              // On desktop it scrolls alone to the popup's edge, on phones with the sheet; it keeps
              // to the half the LoRA choices take, so Vary stays where it is.
              <div class="md:-mx-4 md:-mb-4 md:min-h-0 md:flex-1 md:overflow-y-auto md:overscroll-contain md:px-4 md:pb-4">
                <div class="space-y-3 md:w-[calc(50%-0.5rem)]">
                  {vary()}
                  {note()}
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
                  <Show when={c()?.axis === "prompt"}>
                    <PromptsField values={c()!.values} onChange={(values) => set({ values })} />
                    <p class="text-xs text-muted">One prompt per line.</p>
                  </Show>
                  <Show when={c()?.axis === "size"}>
                    <div class="-mx-3">
                      <For each={sizes()} keyed={(t) => t.name}>
                        {(t) => (
                          <Choice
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
              </div>
            }
          >
            <LoraAxis
              c={c()!}
              set={set}
              loras={loras.data ?? []}
              loading={loras.isPending}
              adding={adding()}
              head={
                <>
                  {vary()}
                  {note()}
                </>
              }
            />
          </Show>
        );
      }}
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
