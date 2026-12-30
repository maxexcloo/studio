import { createSignal, For, Show } from "solid-js";

import type { DreamPersonal } from "../../../api/types.gen";
import { hasPlugin, isAdmin, useMe } from "../../../queries/account/settings";
import { useModels } from "../../../queries/models/models";
import { Chips } from "../../../ui/buttons/chips";
import { Segmented } from "../../../ui/buttons/segmented";
import { Slider } from "../../../ui/fields/slider";
import { SwitchRow } from "../../../ui/fields/switch";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { useDreamState, useSaveAllocation, useSaveDreamSettings } from "../../dream/queries/deck";

type Numeric = {
  [K in keyof DreamPersonal]: DreamPersonal[K] extends number ? K : never;
}[keyof DreamPersonal];

const MIX: Numeric[] = ["mixComparisons", "mixExisting", "mixNew"];

/** Each daily limit, its label and its hint; 0 makes none of that kind. */
const LIMITS = [
  ["imageLimit", "Daily Limit: Images", "Caps the images Dream makes each day."],
  ["videoLimit", "Daily Limit: Videos", "Caps the videos Dream makes each day."],
] as const;

/** Each site Dream learns from: its setting, its label and its plugin. */
const SITES = [
  ["learnCivitai", "Civitai", "civitai"],
  ["learnReddit", "Reddit", "reddit"],
] as const;

const lengths: [string, string][] = [
  ["0", "Off"],
  ["-1", "Automatic"],
  ["20", "20 s"],
  ["30", "30 s"],
];
const longClips: [string, string][] = [
  ["off", "Off"],
  ["sometimes", "Sometimes"],
  ["often", "Often"],
];
const explorations: [string, string][] = [
  ["familiar", "Familiar"],
  ["balanced", "Balanced"],
  ["exploratory", "Exploratory"],
];
const upscales: [string, string][] = [
  ["off", "Off"],
  ["auto", "Automatic"],
  ["2x", "2×"],
  ["4x", "4×"],
];

/** Dream's settings: what it makes, how much, and what it does with what you like. Whether it runs is Pause or Resume in its `⋯`. */
export default function Dream() {
  const state = useDreamState();
  const models = useModels();
  const save = useSaveDreamSettings();
  const [local, setLocal] = createSignal<Partial<DreamPersonal>>({});
  const value = <K extends keyof DreamPersonal>(key: K) =>
    (local()[key] ?? state.data.settings[key]) as DreamPersonal[K];
  const allocate = useSaveAllocation();
  const [limits, setLimits] = createSignal<Partial<Record<"imageLimit" | "videoLimit", number>>>(
    {},
  );
  const limit = (key: "imageLimit" | "videoLimit") =>
    limits()[key] ?? Math.min(state.data.allocation[key] ?? Infinity, state.data.limits[key]);
  const canMakeLongClips = () =>
    limit("videoLimit") > 0 &&
    !!models.data?.some(
      (m) => m.capabilities.kind === "video" && (m.capabilities.length?.maxLongFrames ?? 0) > 0,
    );
  let limitTimer = 0;
  const setLimit = (key: "imageLimit" | "videoLimit", v: number) => {
    setLimits((l) => ({ ...l, [key]: v }));
    clearTimeout(limitTimer);
    limitTimer = window.setTimeout(() => {
      const clear = () => setLimits({});
      // Both limits go together: Studio saves the pair, so one sent alone would reset the other.
      void allocate.mutate({ ...state.data.allocation, ...limits() }).then(clear, clear);
    }, 400);
  };
  const resetLimit = (key: "imageLimit" | "videoLimit") =>
    limit(key) !== state.data.limits[key]
      ? () => {
          clearTimeout(limitTimer);
          setLimits({});
          void allocate.mutate({ ...state.data.allocation, [key]: null });
        }
      : undefined;
  const me = useMe();
  const mixKeys = (): Numeric[] => (hasPlugin(me, "compare") ? MIX : ["mixExisting", "mixNew"]);
  const reset = <K extends keyof DreamPersonal>(key: K) =>
    value(key) !== state.data.defaults[key]
      ? () =>
          // The mix's shares go back together, as they total 100.
          save.mutate(
            MIX.includes(key as Numeric)
              ? Object.fromEntries(MIX.map((k) => [k, state.data.defaults[k]]))
              : { [key]: state.data.defaults[key] },
          )
      : undefined;
  let timer = 0;
  // Sliders save once they settle; switches save at once.
  const slide = (key: Numeric, v: number) => {
    // The mix's shares always total 100: moving one shares what is left between the others as
    // they stood, or evenly when both are at 0.
    const activeMix = mixKeys();
    if (activeMix.includes(key)) {
      const others = activeMix.filter((k) => k !== key);
      if (others.length === 1) {
        const [other] = others;
        setLocal((l) => ({ ...l, mixComparisons: 0, [key]: v, [other]: 100 - v }));
      } else {
        const [a, b] = others;
        const left = 100 - v;
        const both = value(a) + value(b);
        const first = Math.round(both ? (left * value(a)) / both : left / 2);
        setLocal((l) => ({ ...l, [key]: v, [a]: first, [b]: left - first }));
      }
    } else {
      setLocal((l) => ({ ...l, [key]: v }));
    }
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      save.mutate(local());
      setLocal({});
    }, 400);
  };
  /** Where an account's ideas come from beside Dream itself: what it saves on each site that is on. */
  const sites = () =>
    SITES.filter(([, , plugin]) => hasPlugin(me, "taste") && hasPlugin(me, plugin));
  /** How many unseen cards of a kind Dream stops at; administrators get a last stop that never does. */
  const Unseen = (p: {
    name: "pauseAfterUnseenImages" | "pauseAfterUnseenVideos";
    label: string;
    hint: string;
    step: number;
  }) => {
    // Dream accepts 1 up to the administrator's unseen limit, which may be below a step.
    const step = () => Math.min(p.step, state.data.limits.unseenLimit);
    const last = () => Math.floor(state.data.limits.unseenLimit / step()) * step();
    const never = () => last() + step();
    return (
      <Slider
        class="py-2.5"
        label={p.label}
        hint={p.hint}
        value={value(p.name) === 0 ? never() : Math.min(last(), Math.max(step(), value(p.name)))}
        min={step()}
        max={isAdmin(me) ? never() : last()}
        step={step()}
        format={(v) => (v > last() ? "Never" : String(v))}
        onChange={(v) => slide(p.name, v > last() ? 0 : v)}
        onDefault={reset(p.name)}
      />
    );
  };
  /** One share of the mix. */
  const Range = (p: { name: Numeric; label: string; hint: string }) => (
    <Slider
      class="py-2.5"
      label={p.label}
      hint={p.hint}
      value={value(p.name)}
      min={0}
      max={100}
      step={5}
      format={(v) => `${v}%`}
      onChange={(v) => slide(p.name, v)}
      onDefault={reset(p.name)}
    />
  );
  const Choice = (p: {
    name: "exploration" | "longClips" | "targetLength" | "upscaleKept";
    label: string;
    options: [string, string][];
    hint: string;
  }) => (
    <Row label={p.label} hint={p.hint} stack onDefault={reset(p.name)}>
      <Segmented
        label={p.label}
        value={String(value(p.name))}
        options={p.options.map(([value, label]) => ({ value, label }))}
        onChange={(v) => save.mutate({ [p.name]: p.name === "targetLength" ? Number(v) : v })}
      />
    </Row>
  );
  return (
    <>
      <Group title="After You Like">
        <Choice
          name="targetLength"
          label="Extend Videos To"
          options={lengths}
          hint="Continues a video you keep or like up to this length."
        />
        <Choice
          name="upscaleKept"
          label="Upscale"
          options={upscales}
          hint="Upscales what you keep or like while Studio is idle."
        />
      </Group>
      <Group title="How Much">
        <For each={LIMITS}>
          {([key, label, hint]) => (
            <Show when={state.data.limits[key] > 0}>
              <Slider
                class="py-2.5"
                label={label}
                hint={hint}
                value={limit(key)}
                min={0}
                max={state.data.limits[key]}
                format={(v) => (v ? `${v} a day` : "Off")}
                onChange={(v) => setLimit(key, v)}
                onDefault={resetLimit(key)}
              />
            </Show>
          )}
        </For>
        <Show when={state.data.limits.unseenLimit > 0}>
          <Show when={limit("imageLimit") > 0}>
            <Unseen
              name="pauseAfterUnseenImages"
              label="Pause After Unseen: Images"
              hint="Stops making images once this many wait for you."
              step={50}
            />
          </Show>
          <Show when={limit("videoLimit") > 0}>
            <Unseen
              name="pauseAfterUnseenVideos"
              label="Pause After Unseen: Videos"
              hint="Stops making videos once this many wait for you."
              step={25}
            />
          </Show>
        </Show>
      </Group>
      <Group title="What Kind">
        <Show when={limit("imageLimit") > 0}>
          <SwitchRow
            label="Characters"
            hint="Suggests someone new to keep, at most once a day."
            checked={value("characters")}
            onChange={(characters) => save.mutate({ characters })}
            onDefault={reset("characters")}
          />
        </Show>
        <Show when={hasPlugin(me, "compare")}>
          <Range
            name="mixComparisons"
            label="Comparisons"
            hint="Shows results side by side to choose between."
          />
        </Show>
        <Range name="mixExisting" label="From Your Gallery" hint="Revisits what you like." />
        <Range name="mixNew" label="New Ideas" hint="Writes something you haven't seen yet." />
        <Show when={limit("videoLimit") > 0}>
          <SwitchRow
            label="Draft Videos First"
            hint="Drafts on a quick model, then remakes what you like."
            checked={value("draftFirst")}
            onChange={(draftFirst) => save.mutate({ draftFirst })}
            onDefault={reset("draftFirst")}
          />
        </Show>
        <Choice
          name="exploration"
          label="Exploration"
          options={explorations}
          hint="How far ideas stray from your likes."
        />
        <Show when={sites().length}>
          <Row
            label="Learn From"
            hint="Makes new takes on what you like or import there, and suggests projects from it."
            stack
            onDefault={
              sites().some(([key]) => reset(key))
                ? () =>
                    save.mutate(
                      Object.fromEntries(sites().map(([key]) => [key, state.data.defaults[key]])),
                    )
                : undefined
            }
          >
            <Chips
              label="Learn From"
              options={sites().map(([, label]) => label)}
              value={sites()
                .filter(([key]) => value(key))
                .map(([, label]) => label)}
              onChange={(labels) =>
                save.mutate(
                  Object.fromEntries(sites().map(([key, label]) => [key, labels.includes(label)])),
                )
              }
            />
          </Row>
        </Show>
        <Show when={canMakeLongClips()}>
          <Choice
            name="longClips"
            label="Long Videos"
            options={longClips}
            hint="How often Dream makes a longer clip."
          />
        </Show>
      </Group>
    </>
  );
}
