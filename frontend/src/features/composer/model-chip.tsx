import { Search } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import {
  type MediaModel,
  modelName,
  useCloudFallbacks,
  useCloudUsage,
  useModels,
} from "../../queries/models";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { pickerKeys } from "../../ui/picker-keys";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { abilities, modelLabel, slots, stateOf } from "./profile";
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

/** The models that take references, to switch to in one tap from one that doesn't. */
export function ReferenceTakers(props: { close: () => void }) {
  const { current, list } = useCurrent();
  const takers = () => list().filter((p) => slots(p.caps).length);
  return (
    <div class="space-y-1">
      <p class="px-3 pb-1 text-sm text-muted">
        {current()?.name} doesn't take references.
        {takers().length ? " Switch to a model that does:" : " No other model here does."}
      </p>
      <For each={takers()}>
        {(p) => (
          <Choice onClick={() => (chooseModel(p), props.close())}>
            <span class="block truncate">{p.name}</span>
            <Show when={abilities(p)}>
              <span class="block truncate text-xs text-muted">{abilities(p)}</span>
            </Show>
          </Choice>
        )}
      </For>
    </div>
  );
}

/**
 * Models to pick from, as every model picker lists them: a search, families A–Z then Other and Cloud,
 * a ready dot, abilities and, for work an agent starts (`limited`), the cloud's daily quota.
 */
export function ModelList(props: {
  list: MediaModel[];
  current?: string;
  onPick: (p: MediaModel) => void;
  limited?: boolean;
}) {
  const models = useModels(),
    usage = useCloudUsage(),
    fallbacks = useCloudFallbacks();
  const [q, setQ] = createSignal("");
  const name = (p: MediaModel, all: MediaModel[]) =>
    modelLabel({ ...p, name: p.name || modelName(models.data, p.id) }, all);
  const groups = createMemo(() => {
    const all = props.list;
    const out = new Map<string, MediaModel[]>();
    for (const p of all)
      if (`${p.name} ${p.family}`.toLowerCase().includes(q().toLowerCase()))
        out.set(p.family, [...(out.get(p.family) ?? []), p]);
    const rank = (f: string) => (f === "Cloud" ? 2 : f === "Other" ? 1 : 0);
    return [...out]
      .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
      .map(
        ([f, items]) =>
          [f, items.sort((a, b) => name(a, all).localeCompare(name(b, all)))] as const,
      );
  });
  const status = (p: MediaModel) => {
    if (p.cloud && props.limited) {
      const u = usage.data,
        to = fallbacks.data?.find((f) => f.kind === p.caps.kind);
      const fallback = to ? ` · Falls back to ${modelName(models.data, to.model)}` : "";
      return u && u.used >= u.limit
        ? `Limit Reached${fallback}`
        : `${u?.used ?? 0} of ${u?.limit ?? 0} Today${fallback}`;
    }
    // The dot shows readiness; only a state that blocks a run is named.
    return stateOf(p.state).blocked ? stateOf(p.state).label : "";
  };
  return (
    <div {...pickerKeys}>
      <TextField
        label="Search Models"
        hideLabel
        value={q()}
        onChange={setQ}
        placeholder="Search Models"
        icon={<Icon of={Search} />}
        inputmode="search"
        class="text-sm pointer-coarse:text-base"
      />
      {/* Keyed, so typing a search keeps the rows that still match. */}
      <For
        each={groups()}
        keyed={([family]) => family}
        fallback={<Empty compact>No models match.</Empty>}
      >
        {(group) => (
          <div>
            <p class="px-3 pt-2 pb-1 text-xs text-muted">{group()[0]}</p>
            <For each={group()[1]} keyed={(p) => p.id}>
              {(p) => (
                <Choice on={props.current === p().id} onClick={() => props.onPick(p())}>
                  <span class="flex items-center gap-2">
                    <Dot state={p().state} />
                    <span class="truncate">{name(p(), props.list)}</span>
                  </span>
                  <For each={[abilities(p()), status(p())].filter(Boolean)}>
                    {(line) => <span class="block truncate pl-4 text-xs text-muted">{line}</span>}
                  </For>
                </Choice>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}

/** The Model chip: the draft's model, and whether it keeps faces. */
export function ModelChip() {
  const models = useModels();
  const { list, current, person } = useCurrent();
  const name = (p: MediaModel) =>
    modelLabel({ ...p, name: p.name || modelName(models.data, p.id) }, list());
  return (
    <Chip
      label="Model"
      text={
        <span class="flex items-center gap-1.5">
          <Dot state={current()?.state ?? ""} />
          {current() ? name(current()!) : "Model"}
          <Show when={person()}>
            <span class="text-muted">· keeps faces</span>
          </Show>
        </span>
      }
      class="w-96"
    >
      {(close) => (
        <div class="space-y-2">
          <Show when={person()}>{(p) => <p class="px-3 text-xs text-muted">{p().why}</p>}</Show>
          <ModelList
            list={list()}
            current={current()?.id}
            onPick={(p) => {
              chooseModel(p);
              close();
            }}
          />
        </div>
      )}
    </Chip>
  );
}
