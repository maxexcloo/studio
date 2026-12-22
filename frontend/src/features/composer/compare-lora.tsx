import { Plus } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { Lora as LibraryLora } from "../../queries/library";
import { useLoraTitle } from "../../queries/library";
import { useFamilyName } from "../../queries/models";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Empty, LoadingState } from "../../ui/empty";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { familyOrder } from "../../ui/menu-items";
import { SwitchRow } from "../../ui/switch";
import { SearchField, TextField } from "../../ui/text-field";
import { loraLine } from "../library/parts";
import { strengthSweep } from "./compare";
import { draft, type Compare } from "./draft";
import { LoraChoice } from "./lora-choice";
import { PickerColumns, SCROLLS } from "./picker";
import { editing, useCurrent } from "./submit";

/** The Compare chip's LoRA axis: the LoRAs to choose from beside those compared, each at its own strengths. */
export function LoraAxis(props: {
  c: Compare;
  set: (patch: Partial<Compare>) => void;
  loras: LibraryLora[];
  loading: boolean;
  /** A phone shows the choices or the strengths. */
  adding: boolean;
}) {
  const { current } = useCurrent();
  const titleOf = useLoraTitle();
  const familyOf = useFamilyName();
  const [q, setQ] = createSignal("");
  const chosen = () => props.c.loras ?? [];
  const on = (name: string) => chosen().some((l) => l.name === name);
  // Speed LoRAs come with their model, hidden ones stay out of pickers and edit ones suit edits only.
  const offered = createMemo(() =>
    props.loras.filter(
      (l) =>
        !l.hidden &&
        l.role !== "speed" &&
        (l.role !== "edit" || on(l.name) || editing(draft(), current())),
    ),
  );
  // Families A–Z under their headings, liked LoRAs first within each.
  const list = createMemo(() => {
    const needle = q().trim().toLowerCase();
    const family = (l: LibraryLora) => (l.family ? familyOf(l.family) : "Other");
    const sorted = offered()
      .filter((l) =>
        [titleOf(l.name), l.name, l.description, ...l.triggers]
          .join(" ")
          .toLowerCase()
          .includes(needle),
      )
      .sort(
        (a, b) =>
          familyOrder(family(a), family(b)) ||
          Number(b.rating === "star") - Number(a.rating === "star") ||
          titleOf(a.name).localeCompare(titleOf(b.name)),
      );
    return sorted.map((l, i) => ({
      lora: l,
      section: family(l) !== (sorted[i - 1] && family(sorted[i - 1]!)) ? family(l) : undefined,
    }));
  });
  const toggle = (l: LibraryLora) =>
    props.set({
      loras: on(l.name)
        ? chosen().filter((x) => x.name !== l.name)
        : [
            ...chosen(),
            {
              name: l.name,
              strengths: strengthSweep(l.range),
              // As the stack sends them, where it holds the LoRA.
              triggers: draft().loras.find((x) => x.name === l.name)?.triggers ?? l.triggers,
            },
          ],
    });
  return (
    <PickerColumns
      adding={props.adding}
      choices={
        <>
          <SearchField label="Search LoRAs" value={q()} onChange={setQ} />
          <div class={SCROLLS}>
            <ul aria-label="LoRA Choices" class="space-y-0.5 max-md:-mx-2">
              <For
                each={list()}
                keyed={(x) => x.lora.name}
                fallback={
                  <li>
                    <Show
                      when={!props.loading}
                      fallback={<LoadingState label="Loading LoRAs" compact />}
                    >
                      <Empty compact>
                        {q().trim() ? "No LoRAs match." : "No LoRAs fit this model."}
                      </Empty>
                    </Show>
                  </li>
                }
              >
                {(x) => (
                  <>
                    <Show when={x().section}>
                      <li class="px-3 pt-2 pb-1 text-xs text-muted">{x().section}</li>
                    </Show>
                    <LoraChoice
                      lora={x().lora}
                      title={titleOf(x().lora.name)}
                      detail={loraLine(x().lora)}
                      on={on(x().lora.name)}
                      onClick={() => toggle(x().lora)}
                    />
                  </>
                )}
              </For>
            </ul>
          </div>
        </>
      }
      chosen={
        <>
          <div class="shrink-0">
            <SwitchRow
              label="Include Without"
              hint="Adds a run with the LoRAs off."
              checked={!!props.c.without}
              onChange={(without) => props.set({ without })}
            />
            <SwitchRow
              label="Mix Selected LoRAs"
              hint="Runs every combination of the strengths."
              checked={!!props.c.mix}
              disabled={chosen().length < 2}
              onChange={(mix) => props.set({ mix })}
            />
          </div>
          <Show when={chosen().length} fallback={<Empty compact>Choose LoRAs to compare.</Empty>}>
            <div class={["space-y-3", SCROLLS]}>
              <For each={chosen()} keyed={(l) => l.name}>
                {(l) => (
                  <Labelled label={titleOf(l().name)}>
                    <Strengths
                      label={`${titleOf(l().name)} Strengths`}
                      values={l().strengths}
                      onChange={(strengths) =>
                        props.set({
                          loras: chosen().map((x) =>
                            x.name === l().name ? { ...x, strengths } : x,
                          ),
                        })
                      }
                    />
                    <Show when={props.loras.find((x) => x.name === l().name)?.range}>
                      {(r) => (
                        <p class="text-xs text-muted">
                          Suggested {r()[0]} to {r()[1]}
                        </p>
                      )}
                    </Show>
                  </Labelled>
                )}
              </For>
            </div>
          </Show>
        </>
      }
    />
  );
}

/** A LoRA's strengths as chips, each removable, and a field that adds one. */
function Strengths(props: {
  label: string;
  values: number[];
  onChange: (values: number[]) => void;
}) {
  const [text, setText] = createSignal("");
  const typed = () => {
    const n = Number(text().trim().replace(",", "."));
    return text().trim() && n > 0 && n <= 2 ? n : undefined;
  };
  const add = () => {
    const v = typed();
    if (!v) return;
    props.onChange([...new Set([...props.values, v])].sort((a, b) => a - b));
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
