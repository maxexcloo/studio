import { Layers, Search, Sparkles } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";

import { persisted } from "../../lib/persisted";
import { undoable } from "../../lib/undo";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { useLoras, type Lora as LibraryLora } from "../../queries/library";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { pickerKeys } from "../../ui/picker-keys";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { draft, updateDraft } from "./draft";
import { LoraStack, MAX } from "./lora-stack";
import { useCurrent } from "./submit";

const SORTS = ["Liked First", "Most Used", "Least Used", "Name"];
const byName = (a: LibraryLora, b: LibraryLora) => a.name.localeCompare(b.name);
const sorters: Record<string, (a: LibraryLora, b: LibraryLora) => number> = {
  "Liked First": (a, b) =>
    Number(b.rating === "star") - Number(a.rating === "star") || byName(a, b),
  "Most Used": (a, b) => b.uses - a.uses || byName(a, b),
  "Least Used": (a, b) => a.uses - b.uses || byName(a, b),
  Name: byName,
};
/** The picker's choices, kept between openings. */
const [browse, setBrowse] = persisted("lora-picker", {
  scope: "fits" as "fits" | "all",
  sort: SORTS[0],
  family: "",
});

/** The LoRAs chip, shown when the model takes LoRAs: a stack of chosen ones and a picker . */
export function LorasChip() {
  const { current } = useCurrent();
  const all = useLoras(),
    fits = useLoras(() => current()?.id);
  const usable = (name: string) => !!fits.data?.some((l) => l.name === name);
  const unavailable = () => draft().loras.filter((l) => fits.data && !usable(l.name)).length;
  const on = () => draft().loras.filter((l) => l.enabled).length;
  return (
    <Chip
      label="LoRAs"
      icon={<Icon of={Layers} />}
      active={!!on()}
      text={[
        draft().loras.length ? `LoRAs · ${on()}` : "LoRAs",
        unavailable() && `${unavailable()} Unavailable`,
      ]
        .filter(Boolean)
        .join(" · ")}
      class="w-128"
    >
      {() => <Picker all={all.data ?? []} usable={usable} />}
    </Chip>
  );
}

function Picker(props: { all: LibraryLora[]; usable: (name: string) => boolean }) {
  const { current } = useCurrent();
  const me = useMe();
  const model = useAssistantModel();
  const [q, setQ] = createSignal("");
  const [finding, setFinding] = createSignal(false);
  const families = createMemo(() =>
    [...new Set(props.all.map((l) => l.family).filter(Boolean))].sort(),
  );
  const stack = () => draft().loras;
  const enabled = () => stack().filter((l) => l.enabled).length;
  const list = createMemo(() =>
    props.all
      .filter(
        (l) =>
          (browse.scope === "all" || props.usable(l.name)) &&
          (!browse.family || l.family === browse.family) &&
          l.name.toLowerCase().includes(q().toLowerCase()) &&
          !stack().some((s) => s.name === l.name),
      )
      .sort(sorters[browse.sort]),
  );
  const add = (l: LibraryLora) =>
    updateDraft({
      loras: [
        ...stack(),
        { name: l.name, strength: l.strength, enabled: enabled() < MAX, triggers: l.triggers },
      ],
    });
  const suggest = async () => {
    const prompt = draft().prompt.trim();
    setFinding(true);
    try {
      const { loras = [] } = await askAssistant({
        action: "loras",
        generationModel: current()?.id,
        model: model(),
        prompt,
      });
      const before = stack();
      const added = (loras ?? [])
        .filter((p) => props.usable(p.name) && !before.some((s) => s.name === p.name))
        .slice(0, Math.max(0, MAX - enabled()));
      if (!added.length) return void toast("No new LoRAs fit this prompt.");
      updateDraft({
        loras: [
          ...before,
          ...added.map((p) => ({ name: p.name, strength: p.strength, enabled: true })),
        ],
      });
      undoable(added.length === 1 ? "LoRA added" : "LoRAs added", () =>
        updateDraft({ loras: before }),
      );
    } finally {
      setFinding(false);
    }
  };
  return (
    <div class="space-y-3">
      <LoraStack all={props.all} usable={props.usable} />
      <div class="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={browse.scope}
          onChange={(scope) => setBrowse({ scope })}
          options={[
            { value: "fits", label: "This Model" },
            { value: "all", label: "All" },
          ]}
        />
        <Select
          label="Sort"
          value={browse.sort}
          options={SORTS}
          onChange={(sort) => setBrowse({ sort })}
          class="w-36"
        />
        <Show when={families().length > 1}>
          <Select
            label="Family"
            value={browse.family}
            options={[{ value: "", label: "Any Family" }, ...families()]}
            onChange={(family) => setBrowse({ family })}
            class="w-36"
          />
        </Show>
        <Show when={hasPlugin(me, "chat") && model() && draft().prompt.trim()}>
          <Button
            variant="secondary"
            size="sm"
            title="Suggest LoRAs"
            disabled={finding()}
            onClick={() => void suggest()}
          >
            <Icon of={Sparkles} />
            {finding() ? "Finding…" : "Suggest"}
          </Button>
        </Show>
      </div>
      <div class="contents" {...pickerKeys}>
        <TextField
          label="Search LoRAs"
          hideLabel
          value={q()}
          onChange={setQ}
          placeholder="Search LoRAs"
          icon={<Icon of={Search} />}
          inputmode="search"
          class="text-sm pointer-coarse:text-base"
        />
        <ul class="space-y-0.5">
          <For
            each={list()}
            fallback={
              <li>
                <Empty compact>No more LoRAs here.</Empty>
              </li>
            }
          >
            {(l) => (
              <li>
                <button
                  type="button"
                  disabled={!props.usable(l.name)}
                  onClick={() => add(l)}
                  data-option
                  class="flex min-h-9 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-default disabled:opacity-40 data-highlighted:bg-default pointer-coarse:min-h-11"
                >
                  <span class="min-w-0 flex-1 truncate">{l.name}</span>
                  <Show when={l.kept !== null}>
                    <span class="shrink-0 text-xs text-muted tabular-nums">Kept {l.kept}%</span>
                  </Show>
                  <Show when={l.rating === "star"}>
                    <Icon of={LIKE} class="size-3.5 fill-star text-star" />
                  </Show>
                  <Show when={l.rating === "hide"}>
                    <Icon of={DISLIKE} class="size-3.5 text-muted" />
                  </Show>
                </button>
              </li>
            )}
          </For>
        </ul>
      </div>
    </div>
  );
}
