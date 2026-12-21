import { Dices, SlidersHorizontal, X } from "lucide";
import { For, Show } from "solid-js";

import { MAX_IMAGE_COUNT } from "../../api/types.gen";
import { Button } from "../../ui/button";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Choice, PickerChip, UseDefault } from "../../ui/picker-chip";
import { Select } from "../../ui/select";
import { Slider } from "../../ui/slider";
import { Stepper } from "../../ui/stepper";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { composer, draft, updateDraft } from "./draft";
import { lengths, qualityLabel } from "./profile";
import { useCount, useCurrent, useStandardLength } from "./submit";

const randomSeed = () => String(Math.floor(Math.random() * 4e9));
/** Whether a recommended range leaves a choice: unknown or wider than one value. */
const open = (range?: number[]) => !range || range[0] !== range[1];

/**
 * Count for local image models: up to what one request makes (eight at most) in a tap, or any
 * number by the stepper, split across requests; cloud models make one at a time.
 */
export function CountChip() {
  const count = useCount();
  const { current } = useCurrent();
  const taps = () =>
    Array.from({ length: Math.min(8, current()?.caps.batch || 8) }, (_, i) => i + 1);
  const name = (n: number) => `${n} Image${n > 1 ? "s" : ""}`;
  return (
    <PickerChip label="Count" text={name(count())} narrow>
      {(close) => (
        <>
          <div class="-mx-3">
            <For each={taps()}>
              {(n) => (
                <Choice
                  on={count() === n}
                  onClick={() => {
                    updateDraft({ count: n });
                    close();
                  }}
                >
                  {name(n)}
                </Choice>
              )}
            </For>
          </div>
          <div class="mt-2 border-t border-separator pt-3 *:justify-between">
            <Stepper
              label="Custom"
              value={count()}
              min={1}
              max={MAX_IMAGE_COUNT}
              onChange={(count) => updateDraft({ count })}
            />
          </div>
        </>
      )}
    </PickerChip>
  );
}

/** A sampler's ID read as words, as samplers are known: dpmpp_2m_sde is DPM++ 2M SDE. */
const samplerName = (id: string) =>
  id
    .split("_")
    .map((w) =>
      w === "dpmpp"
        ? "DPM++"
        : /\d|^(sde|lcm|ddim|ddpm)$/.test(w)
          ? w.toUpperCase()
          : w[0]!.toUpperCase() + w.slice(1),
    )
    .join(" ");

/** Video Length: the seconds the model's card allows, its default marked. */
export function LengthChip() {
  const { current } = useCurrent();
  const own = useStandardLength(current);
  const range = () => lengths(current()?.caps ?? { kind: "video" });
  // The model's own length, rounded to whole seconds, is one of the choices, marked Default.
  const standard = () => Math.round(own() || range().fallback);
  const choices = () =>
    range().choices.length
      ? [...new Set([...range().choices, standard()])].filter(Boolean).sort((a, b) => a - b)
      : [];
  const seconds = () => draft().seconds || standard();
  return (
    <Show when={choices().length}>
      <PickerChip label="Length" text={`${seconds()} s`} narrow>
        {(close) => (
          <div class="-mx-3">
            <For each={choices()} keyed={false}>
              {(s) => (
                <Choice
                  on={s() === seconds()}
                  onClick={() => {
                    updateDraft({ seconds: s() === standard() ? 0 : s() });
                    close();
                  }}
                  hint={s() === standard() ? "Default" : undefined}
                >
                  {s()} Second{s() === 1 ? "" : "s"}
                </Choice>
              )}
            </For>
          </div>
        )}
      </PickerChip>
    </Show>
  );
}

/** A set seed shows as a chip; a tap clears it. */
export function SeedChip() {
  return (
    <Show when={draft().seed}>
      <Button
        size="sm"
        variant="secondary"
        aria-label={`Clear Seed ${draft().seed}`}
        onClick={() => updateDraft({ seed: "" })}
        class="shrink-0 gap-1.5 tabular-nums"
      >
        Seed {draft().seed}
        <Icon of={X} class="size-3.5 opacity-60" />
      </Button>
    </Show>
  );
}

/** Settings: guidance, steps, sampler, seed and transparency, with the model's defaults as placeholders. Cloud models pick only a quality and, for a video with sound, Sound. */
export function SettingsChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: "image" };
  // Setting a default by hand is the default, so nothing is left to undo.
  const unlessDefault = <T,>(value: T, standard: T | undefined) =>
    value === standard ? undefined : value;
  const steps = () => caps().defaultSteps ?? 20;
  const tuned = () =>
    draft().steps !== undefined || draft().guidance !== undefined || !!draft().sampler;
  const quality = () => current()?.qualities?.[0];
  const differs = () =>
    !!draft().seed ||
    draft().upscale ||
    (current()?.cloud
      ? (!!draft().quality && draft().quality !== quality()) || draft().sound === false
      : tuned() || draft().transparent);
  return (
    <PickerChip
      label="Settings"
      panel
      icon={<Icon of={SlidersHorizontal} />}
      text="Settings"
      active={tuned()}
      titled
      actions={
        <Show when={differs()}>
          <UseDefault
            onClick={() =>
              updateDraft({
                steps: undefined,
                guidance: undefined,
                sampler: undefined,
                transparent: false,
                seed: "",
                upscale: false,
                quality: quality(),
                sound: undefined,
              })
            }
          />
        </Show>
      }
    >
      {() => (
        <div class="space-y-2">
          <Show
            when={!current()?.cloud}
            fallback={
              <div class="space-y-2">
                <Show when={current()!.qualities?.length}>
                  <Labelled label="Quality">
                    <Select
                      label="Quality"
                      value={draft().quality ?? current()!.qualities![0]}
                      options={current()!.qualities!.map((value) => ({
                        value,
                        label: qualityLabel(value),
                      }))}
                      onChange={(quality) => updateDraft({ quality })}
                    />
                  </Labelled>
                </Show>
                <Show when={caps().kind === "video" && caps().audio}>
                  <SwitchRow
                    label="Sound"
                    checked={draft().sound !== false}
                    onChange={(sound) => updateDraft({ sound: sound ? undefined : false })}
                  />
                </Show>
              </div>
            }
          >
            <div class="space-y-2">
              {/* The card's recommended range bounds each slider. */}
              <Show when={caps().guidance !== undefined && open(caps().guidanceRange)}>
                <Slider
                  label="Guidance"
                  value={draft().guidance ?? caps().guidance!}
                  onChange={(v) => updateDraft({ guidance: unlessDefault(v, caps().guidance) })}
                  min={caps().guidanceRange?.[0] ?? 1}
                  max={caps().guidanceRange?.[1] ?? 10}
                  step={0.5}
                  format={(v) => (draft().guidance === undefined ? `${v} · Default` : String(v))}
                />
              </Show>
              <Show when={!caps().fixedSteps && open(caps().stepRange)}>
                <Slider
                  label="Steps"
                  value={draft().steps ?? steps()}
                  onChange={(v) => updateDraft({ steps: unlessDefault(v, steps()) })}
                  // A Library record's default may sit outside the card's recommended range.
                  min={Math.min(caps().stepRange?.[0] ?? 1, caps().defaultSteps ?? Infinity)}
                  max={Math.max(
                    caps().stepRange?.[1] ?? caps().maxSteps ?? 60,
                    caps().defaultSteps ?? 0,
                  )}
                  format={(v) => (draft().steps === undefined ? `${v} · Default` : String(v))}
                />
              </Show>
              <Show when={(caps().samplers?.length ?? 0) > 1}>
                <Labelled label="Sampler">
                  <Select
                    label="Sampler"
                    value={draft().sampler ?? caps().samplers![0]}
                    options={caps().samplers!.map((value) => ({
                      value,
                      label: samplerName(value),
                    }))}
                    onChange={(v) =>
                      updateDraft({ sampler: unlessDefault(v, caps().samplers![0]) })
                    }
                  />
                </Labelled>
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
            </div>
          </Show>
          <Show when={composer.kind === "image"}>
            <SwitchRow
              label="Draft Then Upscale"
              hint="Fast drafts; liked ones upscale 2×."
              checked={draft().upscale}
              onChange={(upscale) => updateDraft({ upscale })}
            />
          </Show>
        </div>
      )}
    </PickerChip>
  );
}
