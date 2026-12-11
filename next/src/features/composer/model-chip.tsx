import { Search } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { modelName, useCloudFallbacks, useCloudUsage, useModels } from "../../queries/models";
import { Icon } from "../../ui/icon";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { abilities, modelLabel, stateOf, type Profile } from "./profile";
import { useCurrent } from "./submit";

const Dot = (props: { state: string }) => (
  <span class={["size-2 shrink-0 rounded-full", stateOf(props.state).dot]} />
);

/** The Model chip: search, families, a ready dot, abilities and the cloud's daily quota. */
export function ModelChip() {
  const models = useModels(),
    usage = useCloudUsage(),
    fallbacks = useCloudFallbacks();
  const { list, current, person } = useCurrent();
  const [q, setQ] = createSignal("");
  const groups = createMemo(() => {
    const out = new Map<string, Profile[]>();
    for (const p of list())
      if (`${p.name} ${p.family}`.toLowerCase().includes(q().toLowerCase()))
        out.set(p.family, [...(out.get(p.family) ?? []), p]);
    // Families A to Z, then Other, then Cloud.
    const rank = (f: string) => (f === "Cloud" ? 2 : f === "Other" ? 1 : 0);
    return [...out]
      .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
      .map(([f, items]) => [f, items.sort((a, b) => a.name.localeCompare(b.name))] as const);
  });
  const name = (p: Profile) =>
    modelLabel({ ...p, name: p.name || modelName(models.data, p.id) }, list());
  const status = (p: Profile) => {
    if (p.cloud) {
      const u = usage.data,
        to = fallbacks.data?.find((f) => f.kind === `cloud.${p.caps.kind}`);
      const fallback = to ? ` · Falls back to ${modelName(models.data, to.model)}` : "";
      return u && u.used >= u.limit
        ? `Limit Reached${fallback}`
        : `${u?.used ?? 0} of ${u?.limit ?? 0} Today${fallback}`;
    }
    return p.state === "resident" ? "" : stateOf(p.state).label;
  };
  // Picking a model keeps the prompt, references and LoRAs; its own defaults replace the settings.
  const pick = (p: Profile, close: () => void) => {
    updateDraft({
      model: p.id,
      steps: undefined,
      guidance: undefined,
      sampler: undefined,
      size: "",
      seconds: 0,
      quality: p.qualities?.[0],
      mask: p.caps.inpaint ? draft().mask : "",
    });
    close();
  };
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
          <TextField
            label="Search Models"
            hideLabel
            value={q()}
            onChange={setQ}
            placeholder="Search Models"
            icon={<Icon of={Search} />}
            inputmode="search"
            class="text-base md:text-sm"
          />
          <For
            each={groups()}
            fallback={<p class="py-6 text-center text-sm text-muted">No models match.</p>}
          >
            {([family, items]) => (
              <div>
                <p class="px-3 pt-2 pb-1 text-xs text-muted">{family}</p>
                <For each={items}>
                  {(p) => (
                    <Choice
                      on={current()?.id === p.id}
                      onClick={() => pick(p, close)}
                      hint={status(p)}
                    >
                      <span class="flex items-center gap-2">
                        <Dot state={p.state} />
                        <span class="truncate">{name(p)}</span>
                      </span>
                      <Show when={abilities(p)}>
                        <span class="block truncate pl-4 text-xs text-muted">{abilities(p)}</span>
                      </Show>
                    </Choice>
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
      )}
    </Chip>
  );
}
