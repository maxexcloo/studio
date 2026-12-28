import { Lock } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { DreamPersonal } from "../../../api/types.gen";
import {
  useDreamState,
  usePause,
  useSaveAllocation,
  useSaveDreamSettings,
} from "../../../queries/dream";
import { useModels } from "../../../queries/models";
import { hasPlugin, isAdmin, useMe } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Locked, Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { Slider } from "../../../ui/slider";
import { SwitchRow } from "../../../ui/switch";

type Numeric = {
  [K in keyof DreamPersonal]: DreamPersonal[K] extends number ? K : never;
}[keyof DreamPersonal];

const MIX: Numeric[] = ["mixComparisons", "mixExisting", "mixNew"];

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

/** Dream: what Dream makes and how much. Values an administrator set show locked. */
export default function Dream() {
  const state = useDreamState();
  const models = useModels();
  const canMakeLongClips = () =>
    value("videos") &&
    !!models.data?.some(
      (m) => m.capabilities.kind === "video" && (m.capabilities.length?.maxLongFrames ?? 0) > 0,
    );
  const save = useSaveDreamSettings();
  const pause = usePause();
  const [local, setLocal] = createSignal<Partial<DreamPersonal>>({});
  const value = <K extends keyof DreamPersonal>(key: K) =>
    (local()[key] ?? state.data.settings[key]) as DreamPersonal[K];
  const allocate = useSaveAllocation();
  const [limits, setLimits] = createSignal<Partial<Record<"imageLimit" | "videoLimit", number>>>(
    {},
  );
  const limit = (key: "imageLimit" | "videoLimit") =>
    limits()[key] ?? state.data.allocation[key] ?? state.data.limits[key];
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
  const locked = (key: keyof DreamPersonal) => state.data.locked?.includes(key);
  const me = useMe();
  const admin = () => isAdmin(me);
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
  // Dream accepts 1 up to the administrator's unseen limit, which may be below a step.
  const unseenStep = (step: number) => Math.min(step, state.data.limits.unseenLimit);
  const Range = (p: {
    name: Numeric;
    label: string;
    hint: string;
    min: number;
    max: number;
    step?: number;
    unit?: string;
  }) => (
    <Show
      when={!locked(p.name)}
      fallback={<LockedRow label={p.label} value={`${value(p.name)}${p.unit ?? ""}`} />}
    >
      <Slider
        class="py-2.5"
        label={p.label}
        hint={p.hint}
        value={Math.min(p.max, Math.max(p.min, value(p.name)))}
        min={p.min}
        max={p.max}
        step={p.step}
        format={(v) => `${v}${p.unit ?? ""}`}
        onChange={(v) => slide(p.name, v)}
        onDefault={reset(p.name)}
      />
    </Show>
  );
  const Choice = (p: {
    name: "exploration" | "longClips" | "targetLength" | "upscaleKept";
    label: string;
    options: [string, string][];
    hint: string;
  }) => (
    <Show
      when={!locked(p.name)}
      fallback={
        <LockedRow
          label={p.label}
          value={p.options.find(([v]) => v === String(value(p.name)))?.[1] ?? ""}
        />
      }
    >
      <Row label={p.label} hint={p.hint} stack onDefault={reset(p.name)}>
        <Segmented
          label={p.label}
          value={String(value(p.name))}
          options={p.options.map(([value, label]) => ({ value, label }))}
          onChange={(v) => save.mutate({ [p.name]: p.name === "targetLength" ? Number(v) : v })}
        />
      </Row>
    </Show>
  );
  return (
    <>
      <Group title="Cards">
        <Show
          when={!state.data.locked?.includes("paused")}
          fallback={<LockedRow label="Dream" value={state.data.paused ? "Off" : "On"} />}
        >
          <SwitchRow
            label="Dream"
            hint={`Makes new cards from your projects${hasPlugin(me, "taste") ? " and taste" : ""}.`}
            checked={!state.data.paused}
            onChange={(on) => pause.mutate(!on)}
          />
        </Show>
        <Show when={canMakeLongClips()}>
          <Choice
            name="longClips"
            label="Long Videos"
            options={longClips}
            hint="How often Dream makes a longer clip."
          />
        </Show>
        <SwitchRow
          label="Make: Images"
          hint="Puts pictures on your cards."
          checked={value("images")}
          onChange={(images) => save.mutate({ images })}
          onDefault={reset("images")}
        />
        <SwitchRow
          label="Make: Videos"
          hint="Puts videos on your cards."
          checked={value("videos")}
          onChange={(videos) => save.mutate({ videos })}
          onDefault={reset("videos")}
        />
        <Show when={value("videos")}>
          <SwitchRow
            label="Draft Videos First"
            hint="Animates pictures on a quick model, then remakes what you like in full."
            checked={value("draftFirst")}
            onChange={(draftFirst) => save.mutate({ draftFirst })}
            onDefault={reset("draftFirst")}
          />
        </Show>
        <Show when={admin() && state.data.limits.unseenLimit > 0}>
          <SwitchRow
            label="Never Pause"
            hint="Keeps making cards, even with many unseen."
            checked={value("neverPause")}
            onChange={(neverPause) => save.mutate({ neverPause })}
            onDefault={reset("neverPause")}
          />
        </Show>
        <Show when={state.data.limits.unseenLimit > 0 && !value("neverPause")}>
          <Range
            name="pauseAfterUnseenImages"
            label="Pause After Unseen: Images"
            hint="Stops making images once this many wait for you."
            min={unseenStep(50)}
            max={state.data.limits.unseenLimit}
            step={unseenStep(50)}
          />
          <Range
            name="pauseAfterUnseenVideos"
            label="Pause After Unseen: Videos"
            hint="Stops making videos once this many wait for you."
            min={unseenStep(25)}
            max={state.data.limits.unseenLimit}
            step={unseenStep(25)}
          />
        </Show>
      </Group>
      <Group title="Daily Limits">
        <For each={[["imageLimit", "Images"] as const, ["videoLimit", "Videos"] as const]}>
          {([key, label]) => (
            <Slider
              class="py-2.5"
              label={label}
              value={limit(key)}
              min={0}
              max={state.data.limits[key]}
              format={(v) => `${v} a day`}
              onChange={(v) => setLimit(key, v)}
              onDefault={resetLimit(key)}
            />
          )}
        </For>
      </Group>
      <Group title="Kept Results">
        <Choice
          name="targetLength"
          label="Extend Videos To"
          options={lengths}
          hint="Continues a video you keep or like up to this length."
        />
        <Show when={hasPlugin(me, "taste") && hasPlugin(me, "civitai")}>
          <SwitchRow
            label="Learn From Civitai"
            hint="Suggests projects from what you save there."
            checked={value("learnCivitai")}
            onChange={(learnCivitai) => save.mutate({ learnCivitai })}
            onDefault={reset("learnCivitai")}
          />
        </Show>
        <Show when={hasPlugin(me, "taste") && hasPlugin(me, "reddit")}>
          <SwitchRow
            label="Learn From Reddit"
            hint="Suggests projects from what you save there."
            checked={value("learnReddit")}
            onChange={(learnReddit) => save.mutate({ learnReddit })}
            onDefault={reset("learnReddit")}
          />
        </Show>
        <Choice
          name="upscaleKept"
          label="Upscale"
          options={upscales}
          hint="Upscales what you keep or like while Studio is idle."
        />
      </Group>
      <Group title="Mix">
        <Show when={value("images")}>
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
            min={0}
            max={100}
            step={5}
            unit="%"
          />
        </Show>
        <Range
          name="mixExisting"
          label="From Your Gallery"
          hint="Revisits what you like."
          min={0}
          max={100}
          step={5}
          unit="%"
        />
        <Range
          name="mixNew"
          label="New Ideas"
          hint="Writes something you haven't seen yet."
          min={0}
          max={100}
          step={5}
          unit="%"
        />
        <Choice
          name="exploration"
          label="Exploration"
          options={explorations}
          hint="How far ideas stray from your likes."
        />
      </Group>
    </>
  );
}

const LockedRow = (props: { label: string; value: string }) => (
  <Locked why="Set by your administrator">
    <Row label={props.label}>
      <span class="text-sm text-muted tabular-nums">{props.value}</span>
      <Icon of={Lock} class="size-3.5 text-muted" />
    </Row>
  </Locked>
);
