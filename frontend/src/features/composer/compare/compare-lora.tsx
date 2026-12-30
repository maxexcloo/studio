import type { JSX } from "@solidjs/web";
import { Plus } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { Lora as LibraryLora } from "../../../queries/library/library";
import { useLoraTitle } from "../../../queries/library/library";
import { Button } from "../../../ui/buttons/button";
import { Chip } from "../../../ui/buttons/chips";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextField } from "../../../ui/fields/text-field";
import { Icon } from "../../../ui/marks/icon";
import { PickerColumns, SCROLLS } from "../../../ui/pickers/picker-columns";
import { Labelled } from "../../../ui/rows/group";
import type { Compare } from "../draft/draft";
import { LoraChoices } from "../loras/lora-choices";
import { strengthSweep } from "./compare";

const byStrength = (values: string[]) => [...new Set(values)].sort((a, b) => Number(a) - Number(b));

/**
 * The Compare chip's LoRA axis, laid out as the LoRAs picker: the LoRAs to choose from under `head`,
 * beside those chosen, each alone or mixed, at their own strengths.
 */
export function LoraAxis(props: {
  c: Compare;
  set: (patch: Partial<Compare>) => void;
  /** Every LoRA, and whether the model takes each. */
  all: LibraryLora[];
  usable: (name: string) => boolean;
  loading: boolean;
  /** A phone's sheet shows the choices rather than the strengths. */
  adding: boolean;
  head: JSX.Element;
}) {
  const titleOf = useLoraTitle();
  const chosen = () => props.c.loras ?? [];
  const has = (name: string) => chosen().some((l) => l.name === name);
  const pick = (l: LibraryLora) =>
    props.set({
      loras: has(l.name)
        ? chosen().filter((x) => x.name !== l.name)
        : [...chosen(), { name: l.name, values: strengthSweep(l.range) }],
    });
  return (
    <PickerColumns
      even
      adding={props.adding}
      choices={
        <LoraChoices
          all={props.all}
          loading={props.loading}
          usable={props.usable}
          chosen={has}
          onPick={pick}
          head={props.head}
        />
      }
      chosen={
        <div class={["space-y-3", SCROLLS]}>
          <Show when={chosen().length > 1}>
            <SwitchRow
              label="Mix Selected LoRAs"
              hint="Runs every combination of the strengths."
              checked={!!props.c.mix}
              onChange={(mix) => props.set({ mix })}
            />
          </Show>
          <For each={chosen()} keyed={(l) => l.name}>
            {(l) => (
              <Labelled label={titleOf(l().name)}>
                <Strengths
                  label={`${titleOf(l().name)} Strengths`}
                  values={l().values}
                  onChange={(values) =>
                    props.set({
                      loras: chosen().map((x) => (x.name === l().name ? { ...x, values } : x)),
                    })
                  }
                />
                <Show when={props.all.find((x) => x.name === l().name)?.range}>
                  {(r) => (
                    <p class="text-xs text-muted">
                      Suggested {r()[0]} to {r()[1]}
                    </p>
                  )}
                </Show>
              </Labelled>
            )}
          </For>
          <SwitchRow
            label="Include Without"
            hint="Adds a run with them off."
            checked={!!props.c.without}
            onChange={(without) => props.set({ without })}
          />
        </div>
      }
    />
  );
}

/** The strengths as chips, each removable, and a field that adds one. */
function Strengths(props: {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = createSignal("");
  const typed = () => {
    const n = Number(text().trim().replace(",", "."));
    return text().trim() && n > 0 && n <= 2 ? String(n) : undefined;
  };
  const add = () => {
    const v = typed();
    if (!v) return;
    props.onChange(byStrength([...props.values, v]));
    setText("");
  };
  return (
    <div role="group" aria-label={props.label} class="flex flex-wrap items-center gap-2">
      <For each={props.values}>
        {(v) => (
          <Chip
            removeLabel={`Remove ${v}`}
            onRemove={() => props.onChange(props.values.filter((x) => x !== v))}
          >
            {v}
          </Chip>
        )}
      </For>
      <div class="flex w-32 items-center gap-1">
        <TextField
          label="Add Strength"
          hideLabel
          placeholder="Add"
          inputmode="decimal"
          enterkeyhint="done"
          value={text()}
          onChange={setText}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
          class="min-w-0"
        />
        <Button variant="ghost" label="Add Strength" disabled={!typed()} onClick={add}>
          <Icon of={Plus} />
        </Button>
      </div>
    </div>
  );
}
