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
import { editing, useCurrent } from "./submit";

const byStrength = (values: string[]) => [...new Set(values)].sort((a, b) => Number(a) - Number(b));

/** The Compare chip's LoRA axis: one LoRA, or the stack mixed, at several strengths. */
export function LoraAxis(props: {
  c: Compare;
  set: (patch: Partial<Compare>) => void;
  loras: LibraryLora[];
  loading: boolean;
}) {
  const { current } = useCurrent();
  const titleOf = useLoraTitle();
  const familyOf = useFamilyName();
  const [q, setQ] = createSignal("");
  const without = () => props.c.values.includes("0");
  const chosen = () => props.loras.find((l) => l.name === props.c.lora);
  // Speed LoRAs come with their model, hidden ones stay out of pickers and edit ones suit edits only.
  const offered = createMemo(() =>
    props.loras.filter(
      (l) =>
        !l.hidden &&
        l.role !== "speed" &&
        (l.role !== "edit" || l.name === props.c.lora || editing(draft(), current())),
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
  const pick = (l: LibraryLora) =>
    props.set({
      lora: l.name,
      values: byStrength([...(without() ? ["0"] : []), ...strengthSweep(l.range)]),
    });
  return (
    <>
      <Show when={draft().loras.filter((l) => l.enabled).length > 1}>
        <SwitchRow
          label="Mix Selected LoRAs"
          hint="Runs every combination of the strengths."
          checked={!!props.c.mix}
          onChange={(mix) => props.set({ mix })}
        />
      </Show>
      <Labelled label="Strengths">
        <Strengths values={props.c.values} onChange={(values) => props.set({ values })} />
        <Show when={!props.c.mix && chosen()?.range}>
          {(r) => (
            <p class="text-xs text-muted">
              Suggested {r()[0]} to {r()[1]}
            </p>
          )}
        </Show>
      </Labelled>
      <SwitchRow
        label="Include Without"
        hint="Adds a run with the LoRA off."
        checked={without()}
        onChange={(on) =>
          props.set({
            values: on ? ["0", ...props.c.values] : props.c.values.filter((v) => v !== "0"),
          })
        }
      />
      <Show when={!props.c.mix}>
        <Labelled label="LoRA">
          <SearchField label="Search LoRAs" value={q()} onChange={setQ} />
          <ul aria-label="LoRA Choices" class="-mx-3 space-y-0.5">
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
                    on={x().lora.name === props.c.lora}
                    onClick={() => pick(x().lora)}
                  />
                </>
              )}
            </For>
          </ul>
        </Labelled>
      </Show>
    </>
  );
}

/** The strengths as chips, each removable, and a field that adds one. */
function Strengths(props: { values: string[]; onChange: (values: string[]) => void }) {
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
    <div role="group" aria-label="Strengths" class="flex flex-wrap items-center gap-2">
      <For each={props.values.filter((v) => v !== "0")}>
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
