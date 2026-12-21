import { For } from "solid-js";

import { elapsed } from "../../lib/format";
import { ready } from "../../queries/client";
import { type MediaModel, modelName, useModelTimes, useModels } from "../../queries/models";
import { GroupedPicker } from "../../ui/grouped-picker";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { draft, updateDraft } from "./draft";
import { abilities, modelLabel, stateOf } from "./profile";
import { useCurrent } from "./submit";

const Dot = (props: { state: string }) => (
  <span class={["size-2 shrink-0 rounded-full", stateOf(props.state).dot]} />
);

/** Picks a model, keeping the prompt, references and LoRAs; its own defaults replace the settings. */
function chooseModel(p: MediaModel) {
  updateDraft({
    model: p.id,
    steps: undefined,
    guidance: undefined,
    sampler: undefined,
    size: "",
    seconds: 0,
    quality: p.qualities?.[0],
    resolution: undefined,
    sound: undefined,
    mask: p.caps.inpaint ? draft().mask : "",
  });
}

/**
 * Models to pick from, as every model picker lists them: a search, families A–Z then Other and Cloud,
 * a ready dot and abilities.
 */
export function ModelList(props: {
  list: MediaModel[];
  current?: string;
  onPick: (p: MediaModel) => void;
}) {
  const models = useModels(),
    times = useModelTimes();
  const name = (p: MediaModel, all: MediaModel[]) =>
    modelLabel({ ...p, name: p.name || modelName(ready(models), p.id) }, all);
  const groups = (q: string) => {
    const all = props.list;
    const find = q.trim().toLowerCase();
    const out = new Map<string, MediaModel[]>();
    for (const p of all)
      if (`${p.name} ${p.family}`.toLowerCase().includes(find))
        out.set(p.family, [...(out.get(p.family) ?? []), p]);
    const rank = (f: string) => (f === "Cloud" ? 2 : f === "Other" ? 1 : 0);
    return [...out]
      .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
      .map(
        ([f, items]) =>
          [f, items.sort((a, b) => name(a, all).localeCompare(name(b, all)))] as const,
      );
  };
  /** How long it usually takes here, then what it can do. */
  const details = (p: MediaModel) => {
    const ms = ready(times)?.[p.id];
    return [ms && `Usually ${elapsed(ms)}`, abilities(p)].filter(Boolean).join(" · ");
  };
  const status = (p: MediaModel) =>
    // The dot shows readiness; only a state that blocks a run is named.
    stateOf(p.state).blocked ? stateOf(p.state).label : "";
  return (
    <GroupedPicker
      label="Search Models"
      groups={groups}
      id={(p) => p.id}
      empty={props.list.length ? "No models match." : "No models yet."}
    >
      {(p) => (
        <Choice on={props.current === p().id} onClick={() => props.onPick(p())}>
          <span class="flex items-center gap-2">
            <Dot state={p().state} />
            <span class="truncate">{name(p(), props.list)}</span>
          </span>
          <For each={[details(p()), status(p())].filter(Boolean)}>
            {(line) => <span class="block truncate pl-4 text-xs text-muted">{line}</span>}
          </For>
        </Choice>
      )}
    </GroupedPicker>
  );
}

/** The Model chip: the draft's model. */
export function ModelChip(props: { shrink?: boolean } = {}) {
  const models = useModels();
  const { list, current } = useCurrent();
  const name = (p: MediaModel) =>
    modelLabel({ ...p, name: p.name || modelName(models.data, p.id) }, list());
  return (
    <PickerChip
      label="Model"
      tall
      shrink={props.shrink}
      text={
        <span class="flex min-w-0 items-center gap-1.5">
          <Dot state={current()?.state ?? ""} />
          <span class="truncate">{current() ? name(current()!) : "Model"}</span>
        </span>
      }
    >
      {(close) => (
        <ModelList
          list={list()}
          current={current()?.id}
          onPick={(p) => {
            chooseModel(p);
            close();
          }}
        />
      )}
    </PickerChip>
  );
}
