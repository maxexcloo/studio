import { Lock } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import type { DreamPersonal } from "../../api/types.gen";
import {
  useDreamState,
  usePause,
  useSaveAllocation,
  useSaveDreamSettings,
} from "../../queries/dream";
import { hasPlugin, isAdmin, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Sheet } from "../../ui/sheet";
import { Slider } from "../../ui/slider";
import { SwitchRow } from "../../ui/switch";
import { setSettingsOpen, settingsOpen } from "./state";

type Numeric = {
  [K in keyof DreamPersonal]: DreamPersonal[K] extends number ? K : never;
}[keyof DreamPersonal];

const lengths: [string, string][] = [
  ["0", "Off"],
  ["-1", "Auto"],
  ["20", "20 s"],
  ["30", "30 s"],
];
const explorations: [string, string][] = [
  ["familiar", "Familiar"],
  ["balanced", "Balanced"],
  ["exploratory", "Exploratory"],
];
const upscales: [string, string][] = [
  ["off", "Off"],
  ["auto", "Auto"],
  ["2x", "2×"],
  ["4x", "4×"],
];

/** Dream Settings: what Dream makes and how much. Values an administrator set show locked. */
export function DreamSettings() {
  return (
    <Sheet
      open={settingsOpen()}
      onOpenChange={setSettingsOpen}
      title="Dream Settings"
      placement="right"
    >
      <Loading fallback={<LoadingState label="Loading Dream Settings" />}>
        <Fields />
      </Loading>
    </Sheet>
  );
}

function Fields() {
  const state = useDreamState();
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
      void allocate.mutate(limits()).then(clear, clear);
    }, 400);
  };
  const locked = (key: keyof DreamPersonal) => state.data.locked?.includes(key);
  const me = useMe();
  const admin = () => isAdmin(me);
  let timer = 0;
  // Sliders save once they settle; switches save at once.
  const slide = (key: Numeric, v: number) => {
    setLocal((l) => ({ ...l, [key]: v }));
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
        label={p.label}
        value={Math.min(p.max, Math.max(p.min, value(p.name)))}
        min={p.min}
        max={p.max}
        step={p.step}
        format={(v) => `${v}${p.unit ?? ""}`}
        onChange={(v) => slide(p.name, v)}
      />
    </Show>
  );
  const Choice = (p: {
    name: "exploration" | "targetLength" | "upscaleKept";
    label: string;
    options: [string, string][];
    hint?: string;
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
      <div class="space-y-1 py-1">
        <span class="block text-sm">{p.label}</span>
        <Segmented
          label={p.label}
          value={String(value(p.name))}
          options={p.options.map(([value, label]) => ({
            value,
            label,
          }))}
          onChange={(v) => save.mutate({ [p.name]: p.name === "targetLength" ? Number(v) : v })}
        />
        <Show when={p.hint}>
          <p class="text-xs text-muted">{p.hint}</p>
        </Show>
      </div>
    </Show>
  );
  return (
    // Two columns on desktop, so the dialog fits the window without a long scroll.
    <div class="grid items-start gap-x-8 gap-y-1 px-2 md:grid-cols-[5fr_6fr]">
      <div class="space-y-1">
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
        <SwitchRow
          label="Make Images"
          hint="Dream's cards include images."
          checked={value("images")}
          onChange={(images) => save.mutate({ images })}
        />
        <SwitchRow
          label="Make Videos"
          hint="Dream's cards include videos."
          checked={value("videos")}
          onChange={(videos) => save.mutate({ videos })}
        />
        <SwitchRow
          label="Never Pause"
          hint="Keeps making cards, even with many unseen."
          checked={value("neverPause")}
          onChange={(neverPause) => save.mutate({ neverPause })}
        />
        <Show when={state.data.limits.unseenLimit > 0 && !value("neverPause")}>
          <Range
            name="pauseAfterUnseenImages"
            label="Pause After Unseen Images"
            min={unseenStep(50)}
            max={state.data.limits.unseenLimit}
            step={unseenStep(50)}
          />
          <Range
            name="pauseAfterUnseenVideos"
            label="Pause After Unseen Videos"
            min={unseenStep(25)}
            max={state.data.limits.unseenLimit}
            step={unseenStep(25)}
          />
        </Show>
        <h3 class="pt-4 text-xs text-muted">Daily Limits</h3>
        <Show when={admin()}>
          <SwitchRow
            label="No Daily Limit"
            hint="Keeps making cards past the daily limits."
            checked={value("noDailyLimit")}
            onChange={(noDailyLimit) => save.mutate({ noDailyLimit })}
          />
        </Show>
        <Show when={!(admin() && value("noDailyLimit"))}>
          <For each={[["imageLimit", "Images"] as const, ["videoLimit", "Videos"] as const]}>
            {([key, label]) => (
              <Slider
                label={label}
                value={limit(key)}
                min={0}
                max={state.data.limits[key]}
                format={(v) => `${v} a day`}
                onChange={(v) => setLimit(key, v)}
              />
            )}
          </For>
          <p class="text-xs text-muted">Up to the admin's daily limits.</p>
        </Show>
      </div>
      <div class="space-y-1">
        <h3 class="pt-4 text-xs text-muted md:pt-1">Kept Results</h3>
        <Choice
          name="targetLength"
          label="Extend Videos To"
          options={lengths}
          hint="Continues a video you keep or like up to this length. Auto extends it once."
        />
        <Choice
          name="upscaleKept"
          label="Upscale"
          options={upscales}
          hint="Upscales what you keep or like while Studio is idle. Auto takes images to 4K and videos to 2×."
        />
        <h3 class="pt-4 text-xs text-muted">Mix</h3>
        <Range name="mixComparisons" label="Comparisons" min={0} max={100} step={5} unit="%" />
        <Range name="mixExisting" label="From Your Gallery" min={0} max={100} step={5} unit="%" />
        <Range name="mixNew" label="New Ideas" min={0} max={100} step={5} unit="%" />
        <p class="text-xs text-muted">
          The share of cards from each source. Together they come to 100% at most.
        </p>
        <Today />
        <Choice
          name="exploration"
          label="Exploration"
          options={explorations}
          hint="How far ideas stray from your likes. Balanced follows what you keep, and strays further when you ask for variety."
        />
      </div>
    </div>
  );
}

/** Today's use of the daily limit, the number Dream Status shows, and its share in each mix group to set beside the sliders. */
function Today() {
  const state = useDreamState();
  const line = (kind: "image" | "video", label: string) => {
    const s = state.data.today?.[kind];
    const total = s ? s.comparison + s.existing + s.new : 0;
    if (!s || !total) return undefined;
    const pct = (n: number) => `${Math.round((n / total) * 100)}%`;
    return `${label}: ${state.data[kind].used}, ${pct(s.comparison)} comparisons, ${pct(s.existing)} from your gallery, ${pct(s.new)} new`;
  };
  const lines = () => [line("image", "Images"), line("video", "Videos")].filter(Boolean);
  return (
    <Show when={lines().length}>
      <div class="py-1 text-xs text-muted">
        <span class="text-foreground">Today</span>
        <For each={lines()} keyed={false}>
          {(l) => <p>{l()}</p>}
        </For>
      </div>
    </Show>
  );
}

const LockedRow = (props: { label: string; value: string }) => (
  <div class="flex min-h-11 items-center gap-2 text-sm" title="Set by your administrator">
    <span class="flex-1">{props.label}</span>
    <span class="text-muted tabular-nums">{props.value}</span>
    <Icon of={Lock} class="size-3.5 text-muted" />
  </div>
);
