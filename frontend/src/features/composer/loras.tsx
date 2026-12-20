import { Layers, Search, Sparkles } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { persisted } from "../../lib/persisted";
import { byName } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { useLibraryItems, useLoras, type Lora as LibraryLora } from "../../queries/library";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { pickerKeys } from "../../ui/picker-keys";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { LoraRating } from "../library/lora-rating";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { LoraStack, MAX } from "./lora-stack";
import { editing, useCurrent } from "./submit";

const SORTS = ["Liked First", "Most Used", "Least Used", "Name"];
const sorters = (
  titleOf: (name: string) => string,
): Record<string, (a: LibraryLora, b: LibraryLora) => number> => {
  const byTitle = (a: LibraryLora, b: LibraryLora) =>
    byName({ name: titleOf(a.name) }, { name: titleOf(b.name) });
  return {
    "Liked First": (a, b) =>
      Number(b.rating === "star") - Number(a.rating === "star") || byTitle(a, b),
    "Most Used": (a, b) => b.uses - a.uses || byTitle(a, b),
    "Least Used": (a, b) => a.uses - b.uses || byTitle(a, b),
    Name: byTitle,
  };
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
  // Radiance sizes a model's LoRA slot to one rank and trims a stack that adds up to more.
  const rank = () =>
    draft()
      .loras.filter((l) => l.enabled)
      .reduce((sum, l) => sum + (fits.data?.find((f) => f.name === l.name)?.rank ?? 0), 0);
  const trimmed = () => {
    const most = current()?.caps.loraRank;
    return most && rank() > most
      ? "Together these LoRAs are more than this model can apply in full, so each may look weaker."
      : undefined;
  };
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
      wide
    >
      {() => <Picker all={all.data ?? []} usable={usable} warning={trimmed()} />}
    </Chip>
  );
}

function Picker(props: {
  all: LibraryLora[];
  usable: (name: string) => boolean;
  warning?: string;
}) {
  const { current } = useCurrent();
  const me = useMe();
  const model = useAssistantModel();
  const entries = useLibraryItems(() => "loras");
  const titles = createMemo(() => new Map((entries.data ?? []).map((e) => [e.id, e.name || e.id])));
  const titleOf = (name: string) => titles().get(name) ?? name;
  const [q, setQ] = createSignal("");
  const [finding, setFinding] = createSignal(false);
  const families = createMemo(() =>
    [...new Set(props.all.map((l) => l.family).filter(Boolean))].sort(),
  );
  const stack = () => draft().loras;
  const enabled = () => stack().filter((l) => l.enabled).length;
  const list = createMemo(() => {
    const needle = q().trim().toLowerCase();
    return props.all
      .filter(
        (l) =>
          (browse.scope === "all" || props.usable(l.name)) &&
          (l.role !== "edit" || editing(draft(), current())) &&
          (browse.scope !== "all" || !browse.family || l.family === browse.family) &&
          (!needle ||
            titleOf(l.name).toLowerCase().includes(needle) ||
            l.name.toLowerCase().includes(needle)) &&
          !stack().some((s) => s.name === l.name),
      )
      .sort(sorters(titleOf)[browse.sort]);
  });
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
        referenceIds: editing(draft(), current()) ? draft().references : undefined,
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
      <LoraStack all={props.all} usable={props.usable} titleOf={titleOf} />
      <Show when={props.warning}>
        <p class="text-xs text-warning">{props.warning}</p>
      </Show>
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
        <Show when={browse.scope === "all" && families().length > 1}>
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
        />
        <ul>
          <For
            each={list()}
            keyed={(l) => l.name}
            fallback={
              <li>
                <Empty compact>
                  {!props.all.length
                    ? "No LoRAs yet."
                    : q().trim()
                      ? "No LoRAs match."
                      : "No more LoRAs here."}
                </Empty>
              </li>
            }
          >
            {(l) => (
              <li class="flex items-center gap-1">
                <Choice
                  disabled={!props.usable(l().name)}
                  onClick={() => add(l())}
                  hint={l().kept !== null && `Kept ${l().kept}%`}
                >
                  <span class="block truncate">{titleOf(l().name)}</span>
                </Choice>
                <LoraRating name={l().name} />
              </li>
            )}
          </For>
        </ul>
      </div>
    </div>
  );
}
