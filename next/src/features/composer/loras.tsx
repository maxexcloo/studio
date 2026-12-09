import { EyeOff, Layers, Search, Star, X } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { useLoras, type Lora as LibraryLora } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { draft, updateDraft, type Lora } from "./draft";
import { useCurrent } from "./submit";

const MAX = 8;
const SORTS = ["Liked First", "Most Kept", "Name"];
const sorters: Record<string, (a: LibraryLora, b: LibraryLora) => number> = {
  "Liked First": (a, b) =>
    Number(b.rating === "like") - Number(a.rating === "like") || b.kept - a.kept,
  "Most Kept": (a, b) => b.kept - a.kept,
  Name: (a, b) => a.name.localeCompare(b.name),
};

/** The LoRAs chip, shown when the model takes LoRAs: a stack of chosen ones and a picker with Dream's "Kept" evidence. */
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
      class="w-[26rem]"
    >
      {() => <Picker all={all.data ?? []} usable={usable} />}
    </Chip>
  );
}

function Picker(props: { all: LibraryLora[]; usable: (name: string) => boolean }) {
  const [scope, setScope] = createSignal<"fits" | "all">("fits");
  const [q, setQ] = createSignal("");
  const [sort, setSort] = createSignal(SORTS[0]);
  const stack = () => draft().loras;
  const set = (name: string, patch: Partial<Lora>) =>
    updateDraft({ loras: stack().map((l) => (l.name === name ? { ...l, ...patch } : l)) });
  const enabled = () => stack().filter((l) => l.enabled).length;
  const list = createMemo(() =>
    props.all
      .filter(
        (l) =>
          (scope() === "all" || props.usable(l.name)) &&
          l.name.toLowerCase().includes(q().toLowerCase()) &&
          !stack().some((s) => s.name === l.name),
      )
      .sort(sorters[sort()]),
  );
  const add = (l: LibraryLora) =>
    updateDraft({
      loras: [
        ...stack(),
        { name: l.name, strength: l.strength, enabled: enabled() < MAX, triggers: l.triggers },
      ],
    });
  const info = (name: string) => props.all.find((l) => l.name === name);

  return (
    <div class="space-y-3">
      <Show when={stack().length}>
        <ul class="space-y-2">
          <For each={stack()}>
            {(l) => (
              <li class="rounded-md bg-default/60 px-3 pb-2">
                <div class="flex items-center gap-1">
                  <div class="min-w-0 flex-1">
                    <SwitchRow
                      label={l.name}
                      hint={props.usable(l.name) ? undefined : "Not for this model"}
                      checked={l.enabled}
                      disabled={!l.enabled && enabled() >= MAX}
                      onChange={(v) => set(l.name, { enabled: v })}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    label={`Remove ${l.name}`}
                    onClick={() => updateDraft({ loras: stack().filter((s) => s.name !== l.name) })}
                  >
                    <Icon of={X} />
                  </Button>
                </div>
                <Slider
                  label="Strength"
                  value={l.strength}
                  onChange={(strength) => set(l.name, { strength })}
                  min={-1}
                  max={2}
                  step={0.05}
                  format={(v) =>
                    `${v.toFixed(2)}${v === info(l.name)?.strength ? " · Default" : ""}`
                  }
                />
                <Show when={l.strength > 1.5 || l.strength < 0}>
                  <p class="text-xs text-warning">
                    Strengths outside 0–1.5 often break the picture.
                  </p>
                </Show>
                <Show when={info(l.name)?.triggers.length}>
                  <div class="flex flex-wrap gap-1.5 pt-1">
                    <For each={info(l.name)!.triggers}>
                      {(t) => {
                        const picked = () => !!l.triggers?.includes(t);
                        return (
                          <button
                            type="button"
                            aria-pressed={picked() ? "true" : "false"}
                            title="Added to the prompt when you generate"
                            onClick={() =>
                              set(l.name, {
                                triggers: picked()
                                  ? l.triggers!.filter((x) => x !== t)
                                  : [...(l.triggers ?? []), t],
                              })
                            }
                            class="rounded-full border border-border px-2.5 py-1 text-xs text-muted aria-pressed:border-foreground aria-pressed:text-foreground"
                          >
                            {t}
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={enabled() >= MAX}>
          <p class="text-xs text-muted">At most {MAX} LoRAs can be on at once.</p>
        </Show>
      </Show>
      <div class="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={scope()}
          onChange={setScope}
          options={[
            { value: "fits", label: "This Model" },
            { value: "all", label: "All" },
          ]}
        />
        <Select label="Sort" value={sort()} options={SORTS} onChange={setSort} class="w-36" />
      </div>
      <TextField
        label="Search LoRAs"
        hideLabel
        value={q()}
        onChange={setQ}
        placeholder="Search LoRAs"
        icon={<Icon of={Search} />}
        inputmode="search"
        class="text-base md:text-sm"
      />
      <ul class="space-y-0.5">
        <For
          each={list()}
          fallback={<li class="py-4 text-center text-sm text-muted">No more LoRAs here.</li>}
        >
          {(l) => (
            <li>
              <button
                type="button"
                disabled={!props.usable(l.name)}
                onClick={() => add(l)}
                class="flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-default disabled:opacity-40 md:min-h-9"
              >
                <span class="min-w-0 flex-1 truncate">{l.name}</span>
                <Show when={l.rating === "like"}>
                  <Icon of={Star} class="size-3.5 fill-star text-star" />
                </Show>
                <Show when={l.rating === "dislike"}>
                  <Icon of={EyeOff} class="size-3.5 text-muted" />
                </Show>
                <span class="text-xs text-muted tabular-nums">
                  Kept {Math.round(l.kept * 100)}%
                </span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
