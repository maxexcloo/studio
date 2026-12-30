import { Combine, Dices, SlidersHorizontal, X } from "lucide";
import { For, Show } from "solid-js";

import { MAX_IMAGE_COUNT } from "../../../api/types.gen";
import { count as counted } from "../../../lib/format";
import { SPEEDS } from "../../../lib/speed";
import { Button } from "../../../ui/buttons/button";
import { Select } from "../../../ui/fields/select";
import { Slider } from "../../../ui/fields/slider";
import { Stepper } from "../../../ui/fields/stepper";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextField } from "../../../ui/fields/text-field";
import { Icon } from "../../../ui/marks/icon";
import { CHOICES, Choice, PickerChip } from "../../../ui/pickers/picker-chip";
import { lengths, qualityLabel, rebalanceLabel, samplerName } from "../../models/profile";
import { useCount, useCurrent, useStandardLength } from "../draft/current";
import { composer, draft, randomSeed, updateDraft, type Draft } from "../draft/draft";
import { UpscaleAfter } from "./upscale-after";

/** Whether a recommended range leaves a choice: unknown or wider than one value. */
const open = (range?: number[]) => !range || range[0] !== range[1];

/**
 * Count for image models: up to what one request makes (eight at most) in a tap, or any number by
 * the stepper, split across requests; a cloud model makes up to eight, one a request.
 */
export function CountChip() {
  const count = useCount();
  const { current } = useCurrent();
  const taps = () =>
    Array.from({ length: Math.min(8, current()?.caps.batch || 8) }, (_, i) => i + 1);
  return (
    <PickerChip label="Count" text={counted(count(), "Image")} narrow>
      {(close) => (
        <div class={CHOICES}>
          <For each={taps()}>
            {(n) => (
              <Choice
                on={count() === n}
                onClick={() => {
                  updateDraft({ count: n });
                  close();
                }}
              >
                {n}
              </Choice>
            )}
          </For>
          <Show when={!current()?.cloud}>
            <div class="mt-1 border-t border-separator px-3 pt-3 *:justify-between in-data-popover:pb-3">
              <Stepper
                label="Custom"
                value={count()}
                min={1}
                max={MAX_IMAGE_COUNT}
                onChange={(count) => updateDraft({ count })}
              />
            </div>
          </Show>
        </div>
      )}
    </PickerChip>
  );
}

const AUDIO_LENGTHS = [5, 10, 15, 30, 60, 90, 120, 180, 240, 300];

/** Video or audio length: the seconds the model's card allows, its default (or Auto for audio) marked. */
export function LengthChip() {
  const { current } = useCurrent();
  const own = useStandardLength(current);
  const audio = () => composer.kind === "audio";
  const most = () => Math.floor(current()?.caps.maxSeconds ?? 0);
  const range = () => lengths(current()?.caps ?? { kind: "video" });
  // A video model's own length, rounded to whole seconds, is one of the choices, marked Default;
  // audio defaults to Auto (0), where the model ends the clip itself.
  const standard = () => (audio() ? 0 : Math.round(own() || range().fallback));
  const choices = () => {
    if (audio()) return most() > 0 ? [...AUDIO_LENGTHS.filter((s) => s < most()), most()] : [];
    return range().choices.length
      ? [...new Set([...range().choices, standard()])].filter(Boolean).sort((a, b) => a - b)
      : [];
  };
  const seconds = () => draft().seconds || standard();
  const inParts = (s: number) => !audio() && s > range().whole;
  return (
    <Show when={choices().length}>
      <PickerChip
        label="Length"
        text={seconds() ? `${seconds()} s` : "Automatic"}
        icon={inParts(seconds()) ? <Icon of={Combine} /> : undefined}
        narrow
      >
        {(close) => (
          <div class={CHOICES}>
            <Show when={audio()}>
              <Choice
                on={!draft().seconds}
                onClick={() => {
                  updateDraft({ seconds: 0 });
                  close();
                }}
                hint="Default"
              >
                Automatic
              </Choice>
            </Show>
            <For each={choices()} keyed={false}>
              {(s, i) => (
                <>
                  <Show when={inParts(s()) && !inParts(choices()[i - 1] ?? 0)}>
                    <p class="px-3 pt-2 pb-1 text-xs text-muted">Longer, Made in Parts</p>
                  </Show>
                  <Choice
                    on={s() === seconds()}
                    onClick={() => {
                      updateDraft({ seconds: s() === standard() ? 0 : s() });
                      close();
                    }}
                    hint={
                      s() === standard() ? (
                        "Default"
                      ) : inParts(s()) ? (
                        <Icon of={Combine} />
                      ) : undefined
                    }
                  >
                    {s()} Second{s() === 1 ? "" : "s"}
                  </Choice>
                </>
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
  const { current } = useCurrent();
  // A cloud model takes no seed: it waits in the draft for one that does.
  return (
    <Show when={draft().seed && !current()?.cloud}>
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

/** Settings: guidance, steps, sampler, scheduler, seed and transparency, with the model's defaults as placeholders. Cloud models pick only a quality and, for a video with sound, Sound. */
export function SettingsChip() {
  const { current } = useCurrent();
  const caps = () => current()?.caps ?? { kind: "image" };
  // Setting a default by hand is the default, so nothing is left to undo.
  const unlessDefault = <T,>(value: T, standard: T | undefined) =>
    value === standard ? undefined : value;
  const steps = () => caps().defaultSteps ?? 20;
  const tuned = () =>
    !!draft().speed ||
    draft().steps !== undefined ||
    draft().guidance !== undefined ||
    !!draft().sampler ||
    !!draft().scheduler ||
    draft().rebalance !== undefined ||
    draft().strength !== undefined ||
    draft().feather !== undefined;
  const quality = () => current()?.qualities?.[0];
  // What the panel shows, but for the seed, which has a chip of its own.
  const changed = () =>
    current()?.cloud
      ? (!!draft().quality && draft().quality !== quality()) || draft().sound === false
      : tuned() || draft().transparent || draft().upscale;
  const differs = () => changed() || (!!draft().seed && !current()?.cloud);
  return (
    <PickerChip
      label="Settings"
      panel
      icon={<Icon of={SlidersHorizontal} />}
      text="Settings"
      active={changed()}
      useDefault={{
        differs: differs(),
        // A cloud model's panel resets its own two; the rest waits in the draft unseen.
        reset: () =>
          updateDraft(
            current()?.cloud
              ? { quality: quality(), sound: undefined }
              : {
                  steps: undefined,
                  guidance: undefined,
                  sampler: undefined,
                  scheduler: undefined,
                  rebalance: undefined,
                  strength: undefined,
                  feather: undefined,
                  speed: undefined,
                  transparent: false,
                  seed: "",
                  upscale: false,
                  upscaleModel: undefined,
                  upscaleSize: undefined,
                  upscaleStrength: undefined,
                  quality: quality(),
                  sound: undefined,
                },
          ),
      }}
    >
      {() => (
        <div class="space-y-2">
          <Show
            when={!current()?.cloud}
            fallback={
              <div class="space-y-2">
                <Show when={current()!.qualities?.length}>
                  <Select
                    label="Quality"
                    value={draft().quality ?? current()!.qualities![0]}
                    options={current()!.qualities!.map((value) => ({
                      value,
                      label: qualityLabel(value),
                    }))}
                    onChange={(quality) => updateDraft({ quality })}
                  />
                </Show>
                <Show when={caps().kind === "video" && caps().audio}>
                  <SwitchRow
                    label="Sound"
                    hint="Off makes the video silent."
                    checked={draft().sound !== false}
                    onChange={(sound) => updateDraft({ sound: sound ? undefined : false })}
                  />
                </Show>
              </div>
            }
          >
            {/* Every label here reads as the sliders' do. */}
            <div class="space-y-2 [&_.label]:text-base [&_.label]:font-normal md:[&_.label]:text-sm">
              {/* The card's recommended range bounds each slider. */}
              <Show when={caps().guidance !== undefined && open(caps().guidanceRange)}>
                <Slider
                  label="Guidance"
                  value={draft().guidance ?? caps().guidance!}
                  onChange={(v) => updateDraft({ guidance: unlessDefault(v, caps().guidance) })}
                  min={caps().guidanceRange?.[0] ?? 1}
                  max={caps().guidanceRange?.[1] ?? 10}
                  step={0.5}
                  typed={0.1}
                  initial={caps().guidance}
                />
              </Show>
              <Show when={caps().kind !== "audio" && !caps().fixedSteps && open(caps().stepRange)}>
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
                  typed={1}
                  initial={steps()}
                />
              </Show>
              <Show when={(caps().samplers?.length ?? 0) > 1}>
                <Select
                  label="Sampler"
                  value={draft().sampler ?? caps().samplers![0]}
                  options={caps().samplers!.map((value) => ({
                    value,
                    label: samplerName(value),
                  }))}
                  onChange={(v) => updateDraft({ sampler: unlessDefault(v, caps().samplers![0]) })}
                />
              </Show>
              <Show when={(caps().schedulers?.length ?? 0) > 1}>
                <Select
                  label="Scheduler"
                  value={draft().scheduler ?? caps().schedulers![0]}
                  options={caps().schedulers!.map((value) => ({
                    value,
                    label: samplerName(value),
                  }))}
                  onChange={(v) =>
                    updateDraft({ scheduler: unlessDefault(v, caps().schedulers![0]) })
                  }
                />
              </Show>
              <Show when={caps().rebalance}>
                {(values) => (
                  <Select
                    label="Rebalance"
                    value={String(draft().rebalance ?? "")}
                    options={[
                      { value: "", label: "Default" },
                      ...values().map((v) => ({ value: String(v), label: rebalanceLabel(v) })),
                    ]}
                    onChange={(v) =>
                      updateDraft({
                        rebalance: values().find((r) => String(r) === v) as Draft["rebalance"],
                      })
                    }
                  />
                )}
              </Show>
              {/* An edit starts from its first picture, and a mask's edge softens. */}
              <Show when={caps().strength && draft().references[0]}>
                <Slider
                  label="Strength"
                  value={draft().strength ?? 1}
                  onChange={(v) => updateDraft({ strength: unlessDefault(v, 1) })}
                  min={0.05}
                  max={1}
                  step={0.05}
                  typed={0.01}
                  initial={1}
                />
              </Show>
              <Show when={caps().feather && draft().mask}>
                <Slider
                  label="Edge Softness"
                  value={draft().feather ?? 0}
                  onChange={(v) => updateDraft({ feather: unlessDefault(v, 0) })}
                  min={0}
                  max={64}
                  typed={1}
                  initial={0}
                />
              </Show>
              <Show when={current()?.twoWays && caps().kind === "image"}>
                <Select
                  label="Speed"
                  value={draft().speed ?? ""}
                  options={SPEEDS}
                  onChange={(v) => updateDraft({ speed: v || undefined })}
                />
              </Show>
              <div class="flex items-end gap-2">
                <TextField
                  label="Seed"
                  value={draft().seed}
                  onChange={(seed) => updateDraft({ seed: seed.replace(/\D/g, "") })}
                  inputmode="numeric"
                  placeholder="Random"
                  class="tabular-nums"
                />
                <Button
                  variant="secondary"
                  label="Random Seed"
                  onClick={() => updateDraft({ seed: String(randomSeed()) })}
                >
                  <Icon of={Dices} />
                </Button>
              </div>
              <Show when={caps().transparent}>
                <SwitchRow
                  label="Transparent Background"
                  hint="Leaves the background clear, for cut-outs and logos."
                  checked={draft().transparent}
                  onChange={(transparent) => updateDraft({ transparent })}
                />
              </Show>
            </div>
          </Show>
          <Show when={composer.kind === "image" && !current()?.cloud}>
            <UpscaleAfter />
          </Show>
        </div>
      )}
    </PickerChip>
  );
}
