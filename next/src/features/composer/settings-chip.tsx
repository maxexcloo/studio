import { Dices, SlidersHorizontal, X } from "lucide";
import { For, Show } from "solid-js";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Select } from "../../ui/select";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { Chip, Choice } from "./chip";
import { draft, updateDraft } from "./draft";
import { lengths } from "./profile";
import { useCurrent } from "./submit";

const randomSeed = () => String(Math.floor(Math.random() * 4e9));

/** Count 1–8 for local image models; cloud models make one at a time. */
export function CountChip() {
  return (
    <Chip
      label="Count"
      floating
      text={`${draft().count} Image${draft().count > 1 ? "s" : ""}`}
      class="w-60"
    >
      {(close) => (
        <div class="grid grid-cols-4 gap-1.5">
          <For each={[1, 2, 3, 4, 5, 6, 7, 8]}>
            {(n) => (
              <button
                type="button"
                aria-pressed={draft().count === n ? "true" : "false"}
                onClick={() => {
                  updateDraft({ count: n });
                  close();
                }}
                class="button button--secondary button--md tabular-nums aria-pressed:bg-accent aria-pressed:text-accent-foreground"
              >
                {n}
              </button>
            )}
          </For>
        </div>
      )}
    </Chip>
  );
}

/** Video Length: the seconds the model's card allows, or its default. */
export function LengthChip() {
  const { current } = useCurrent();
  const range = () => lengths(current()?.caps ?? { kind: "video" });
  return (
    <Chip
      label="Length"
      floating
      text={draft().seconds ? `${draft().seconds} s` : "Default Length"}
      class="w-60"
    >
      {(close) => (
        <div>
          <Choice
            on={!draft().seconds}
            onClick={() => {
              updateDraft({ seconds: 0 });
              close();
            }}
            hint={range().fallback ? `${range().fallback} s` : undefined}
          >
            Default Length
          </Choice>
          <For
            each={range().choices}
            fallback={<p class="px-3 py-2 text-xs text-muted">This model sets its own length.</p>}
          >
            {(s) => (
              <Choice
                on={draft().seconds === s}
                onClick={() => {
                  updateDraft({ seconds: s });
                  close();
                }}
              >
                {s} Seconds
              </Choice>
            )}
          </For>
        </div>
      )}
    </Chip>
  );
}

/** A set seed shows as a chip; a tap clears it. */
export function SeedChip() {
  return (
    <Show when={draft().seed}>
      <button
        type="button"
        aria-label={`Clear Seed ${draft().seed}`}
        onClick={() => updateDraft({ seed: "" })}
        class="button button--secondary button--sm shrink-0 gap-1.5 rounded-full tabular-nums"
      >
        Seed {draft().seed}
        <Icon of={X} class="size-3.5 opacity-60" />
      </button>
    </Show>
  );
}

/** Settings: guidance, steps, sampler, seed and transparency, with the model's defaults as placeholders. Cloud models only pick a quality. */
export function SettingsChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: "image" };
  return (
    <Chip
      label="Settings"
      icon={<Icon of={SlidersHorizontal} />}
      active={draft().steps !== undefined || draft().guidance !== undefined || !!draft().sampler}
      class="w-80"
    >
      {() => (
        <Show
          when={!current()?.cloud}
          fallback={
            <Show
              when={current()?.qualities?.length}
              fallback={<p class="text-sm text-muted">This model has no settings.</p>}
            >
              <Select
                label="Quality"
                value={draft().quality ?? current()!.qualities![0]}
                options={current()!.qualities!}
                onChange={(quality) => updateDraft({ quality })}
              />
            </Show>
          }
        >
          <div class="space-y-2">
            <Show when={caps().guidance !== undefined}>
              <Slider
                label="Guidance"
                value={draft().guidance ?? caps().guidance!}
                onChange={(guidance) => updateDraft({ guidance })}
                min={1}
                max={10}
                step={0.5}
                format={(v) => (draft().guidance === undefined ? `${v} · Default` : String(v))}
              />
            </Show>
            <Show when={!caps().fixedSteps}>
              <Slider
                label="Steps"
                value={draft().steps ?? caps().defaultSteps ?? 20}
                onChange={(steps) => updateDraft({ steps })}
                min={1}
                max={60}
                format={(v) => (draft().steps === undefined ? `${v} · Default` : String(v))}
              />
            </Show>
            <Show when={caps().samplers?.length}>
              <div class="space-y-1">
                <p class="text-sm">Sampler</p>
                <Select
                  label="Sampler"
                  value={draft().sampler ?? caps().samplers![0]}
                  options={caps().samplers!}
                  onChange={(sampler) => updateDraft({ sampler })}
                />
              </div>
            </Show>
            <div class="flex items-end gap-2">
              <TextField
                label="Seed"
                value={draft().seed}
                onChange={(seed) => updateDraft({ seed: seed.replace(/\D/g, "") })}
                inputmode="numeric"
                placeholder="Random"
                class="text-base tabular-nums md:text-sm"
              />
              <Button
                variant="secondary"
                label="Random Seed"
                onClick={() => updateDraft({ seed: randomSeed() })}
              >
                <Icon of={Dices} />
              </Button>
            </div>
            <Show when={caps().transparent}>
              <SwitchRow
                label="Transparent Background"
                checked={draft().transparent}
                onChange={(transparent) => updateDraft({ transparent })}
              />
            </Show>
            <Button
              variant="tertiary"
              class="w-full"
              onClick={() =>
                updateDraft({
                  steps: undefined,
                  guidance: undefined,
                  sampler: undefined,
                  transparent: false,
                })
              }
            >
              Reset to Model Defaults
            </Button>
          </div>
        </Show>
      )}
    </Chip>
  );
}
