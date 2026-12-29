import type { JSX } from "@solidjs/web";
import { useQuery } from "@tanstack/solid-query";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";

import type { PluginAppSetting } from "../../../api/types.gen";
import { settingsQueries } from "../../../data/core";
import { lockReason } from "../../../lib/locked";
import { useRevealed } from "../../../lib/reveal";
import { collate } from "../../../lib/sort";
import { useModelNameOrId, type MediaModel } from "../../../queries/models";
import { hasPlugin, useAppSettings, useMe, useSaveSetting } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { EnvCallout, extractEnvVar } from "../../../ui/env-callout";
import { Group } from "../../../ui/group";
import { Locked, Row, RowValue } from "../../../ui/row";
import { Select, type Choice } from "../../../ui/select";
import { type Stat, Stats } from "../../../ui/stat-table";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { TextLink } from "../../../ui/text-link";
import { presetName } from "../../chat/presets";
import { keyTitle as title } from "../form";
import { ModelSelect } from "../model-select";
import { useSettingChoices } from "./config-choices";
import { EditSetting } from "./config-edit";
import { HoursSelect } from "./hours-select";
import { ZoneSelect } from "./zone-select";

/** Labels that say more than a setting's key. */
const LABELS: Record<string, string> = {
  "assistant.model": "While You're Here",
  "assistant.away-model": "While You're Away",
  "auth.password-sign-in": "Password Sign-In",
  "background.captions-window": "Hours",
  "background.dream-proposals": "Suggestions",
  "background.dream-reviews": "Reviews",
  "background.dream-reviews-window": "Hours",
  "background.embeddings-window": "Hours",
  "background.timezone": "Time Zone",
  "background.window": "Hours",
  "benchmarks.betterbench": "BetterBench",
  "benchmarks.microbenchmark": "microBenchmark",
  "benchmarks.qualitybench": "QualityBench",
  "plugins.cloud.api-key-env": "Media Gateway Key Variable",
  "plugins.cloud.chat.api-key-env": "Text & Embedding Gateway Key Variable",
  "plugins.cloud.chat.metrics-header": "Gateway Metrics Header",
  "plugins.cloud.chat.metrics-token-env": "Gateway Metrics Token Variable",
  "plugins.cloud.chat.metrics-url": "Gateway Metrics URL",
  "plugins.cloud.chat.url": "Text & Embedding Gateway URL",
  "plugins.cloud.grok-usage.management-key-env": "Grok Quota Key Variable",
  "plugins.cloud.grok-usage.url": "Grok Quota API URL",
  "plugins.cloud.url": "Media Gateway URL",
  "plugins.dream.window": "Hours",
  "radiance.api-key-env": "API Key Variable",
  "radiance.text-api-key-env": "Text Server Key Variable",
  "radiance.text-url": "Text Server URL",
  "server.public-url": "Public Address",
};
/** Group titles that say more than a block's key. */
const BLOCKS: Record<string, string> = {
  agent: "Studio Agent",
  auth: "Sign-In",
  background: "Schedule",
  benchmarks: "Benchmarks",
  server: "Server",
};
/** A setting's group (its plugin or block; Studio for top-level keys) and its label within it. */
const names = (key: string) => {
  const parts = key.split(".");
  const blockGroup =
    parts[0] === "plugins" ? title([parts[1]]) : (BLOCKS[parts[0]] ?? title([parts[0]]));
  if (LABELS[key]) return { group: blockGroup, label: LABELS[key] };
  if (parts[0] === "plugins")
    return parts[2] === "enabled"
      ? { group: "Enabled", label: title([parts[1]]) }
      : { group: title([parts[1]]), label: title(parts.slice(2)) };
  if (parts.length === 1) return { group: "Studio", label: title(parts) };
  return { group: blockGroup, label: title(parts.slice(1)) };
};
/** A value as text: what is set, else what Studio uses in its place. */
const effective = (s: PluginAppSetting, agent: boolean) => {
  const text = (v: unknown) =>
    Array.isArray(v) ? v.join(", ") : (presetName(String(v)) ?? String(v));
  const set = Array.isArray(s.value) ? s.value.length > 0 : s.value != null && s.value !== "";
  if (set) return text(s.value);
  if (s.default != null && s.default !== "" && !(Array.isArray(s.default) && !s.default.length))
    return `Default · ${text(s.default)}`;
  // studio-agent beside Radiance keeps its own folders, which one too old to report leaves unnamed.
  if (s.effective) return `Default · ${text(s.effective)}`;
  if (agent && s.key.startsWith("agent.")) return "From Studio Agent";
  return "None";
};
const NONE = "unset";

/** The Administration page each block's settings show on; a plugin's only while it runs. */
const HOMES: Record<string, string> = {
  agent: "connections",
  assistant: "assistant",
  auth: "upkeep",
  background: "upkeep",
  benchmarks: "upkeep",
  civitai: "connections",
  cloud: "connections",
  dream: "dream",
  gallery: "upkeep",
  generation: "generation",
  mcp: "connections",
  models: "assistant",
  radiance: "generation",
  reddit: "connections",
  safety: "upkeep",
  server: "upkeep",
  shares: "connections",
  updates: "upkeep",
};
/** Whether a setting holds something: a number of 0 is none. */
const filled = (s: PluginAppSetting) => (Array.isArray(s.value) ? s.value.length > 0 : !!s.value);
/** The page a setting shows on; Plugins keeps only the switches and what an off plugin can't start without. */
function usePlace() {
  const me = useMe();
  const connections = useQuery(() => settingsQueries.connections());
  return (s: PluginAppSetting) => {
    const [block, plugin, field] = s.key.split(".");
    if (block === "plugins" && field === "enabled") return "plugins";
    if (block === "plugins" && !hasPlugin(me, plugin)) return s.required ? "plugins" : undefined;
    if (s.needs && !hasPlugin(me, s.needs)) return undefined;
    if (connections.data?.some((c) => c.settings?.includes(s.key))) return "connections";
    return HOMES[block === "plugins" ? plugin : block] ?? "plugins";
  };
}

/** Plugins: which run, each linking to its page, and what an off one can't start without. A value in studio.yaml wins and shows locked. */
export default function Plugins() {
  return <Placed section="plugins" />;
}

/** Values shown in place of what is saved, and changed there, until whoever holds them saves them. */
type Held = {
  values: Record<string, string | null>;
  set: (key: string, value: string | null) => void;
};

type Note = (key: string, value: PluginAppSetting["value"] | undefined) => JSX.Element;
type Hint = (
  setting: PluginAppSetting,
  value: PluginAppSetting["value"] | undefined,
) => JSX.Element;

/** The settings that show in a section, under a heading for each block. */
export function Placed(props: {
  held?: Held;
  section: string;
  /** Which of the section's settings show, by key; by default all. */
  only?: (key: string) => boolean;
  groupOf?: (key: string) => string | undefined;
  /** The section's own groups by title, A–Z among the settings' groups. */
  own?: Record<string, () => JSX.Element>;
  /** Rows atop a group by its title, which shows even without settings. */
  lead?: Record<string, () => JSX.Element>;
  /** Rows after a group's settings by its title, which shows even without settings. */
  trail?: Record<string, () => JSX.Element>;
  /** A line under a setting's hint, by its key and value, such as how its task stands. */
  note?: Note;
  /** A setting's hint in place of its description, where something more useful is known. */
  hint?: Hint;
}) {
  const place = usePlace();
  return (
    <Settings
      section={props.section}
      groupOf={props.groupOf}
      own={props.own}
      lead={props.lead}
      trail={props.trail}
      held={props.held}
      note={props.note}
      hint={props.hint}
      match={(s) => place(s) === props.section && (props.only?.(s.key) ?? true)}
    />
  );
}

function Settings(props: {
  match: (s: PluginAppSetting) => boolean;
  section: string;
  /** Each setting's group, by default its plugin or block. */
  groupOf?: (key: string) => string | undefined;
  own?: Record<string, () => JSX.Element>;
  lead?: Record<string, () => JSX.Element>;
  trail?: Record<string, () => JSX.Element>;
  held?: Held;
  note?: Note;
  hint?: Hint;
}) {
  const settings = useAppSettings();
  const choices = useSettingChoices(() => settings.data ?? []);
  const agent = () => !!settings.data?.find((s) => s.key === "agent.url")?.value;
  const groups = createMemo(() => {
    const shown = (settings.data ?? []).filter(props.match);
    const groupOf = (s: PluginAppSetting) => props.groupOf?.(s.key) ?? names(s.key).group;
    // Which plugins run leads, then the rest A–Z.
    const rank = (g: string) => (g === "Enabled" ? 0 : 1);
    return [
      ...new Set([
        ...shown.map(groupOf),
        ...Object.keys(props.own ?? {}),
        ...Object.keys(props.lead ?? {}),
        ...Object.keys(props.trail ?? {}),
      ]),
    ]
      .sort((a, b) => rank(a) - rank(b) || collate(a, b))
      .map((group) => ({
        group,
        list: shown
          .filter((s) => groupOf(s) === group)
          .sort((a, b) => collate(names(a.key).label, names(b.key).label)),
      }));
  });
  const shown = useRevealed(groups, (g) => g.list);
  const isHeld = (key: string) => !!props.held && key in props.held.values;
  const on = (s: PluginAppSetting) => (s.value ?? s.default) === true;
  // What a plugin's switch waits for: while it is on, the plugins that need it; while it is off, the
  // plugins it needs, then the settings it can't start without, while none is set, and its key.
  const waits = (s: PluginAppSetting) => {
    const [block, plugin, field] = s.key.split(".");
    if (block !== "plugins" || field !== "enabled") return undefined;
    const switches = (settings.data ?? []).filter((o) => /^plugins\.[^.]+\.enabled$/.test(o.key));
    if (on(s)) {
      const needing = switches.filter((o) => on(o) && o.requires?.includes(plugin));
      return needing.length
        ? `Turn off ${needing.map((o) => names(o.key).label).join(" and ")} first.`
        : undefined;
    }
    const off = switches.filter((o) => !on(o) && s.requires?.includes(o.key.split(".")[1]));
    if (off.length) return `Turn on ${off.map((o) => names(o.key).label).join(" and ")} first.`;
    const required = (settings.data ?? []).filter(
      (r) => r.required && r.key.startsWith(`plugins.${plugin}.`),
    );
    return (
      [
        required.length &&
          !required.some(filled) &&
          `Set ${required.map((r) => names(r.key).label).join(" or ")} first.`,
        s.missing && !extractEnvVar(s.missing) && `Needs ${s.missing}.`,
      ]
        .filter(Boolean)
        .join(" ") || undefined
    );
  };
  return (
    <>
      {/* Keyed by name, as the groups are rebuilt on every change and must not remount their fields. */}
      <For each={shown.groups()} keyed={(g) => g.group}>
        {(g) => (
          <Show when={!props.own?.[g().group]} fallback={untrack(() => props.own![g().group]!())}>
            <Group title={g().group || undefined}>
              {untrack(() => props.lead?.[g().group]?.())}
              <For each={shown.rows(g())} keyed={(s) => s.key}>
                {(s) => (
                  <Setting
                    setting={isHeld(s().key) ? { ...s(), value: props.held!.values[s().key] } : s()}
                    hold={
                      isHeld(s().key)
                        ? (value) => props.held!.set(s().key, value as string | null)
                        : undefined
                    }
                    choices={choices().choices.get(s().key)}
                    models={choices().models.get(s().key)}
                    unavailable={choices().unavailable.has(s().key)}
                    agent={agent()}
                    waits={waits(s())}
                    note={props.note}
                    hint={props.hint}
                  />
                )}
              </For>
              <Show when={props.section === "assistant"}>
                <AssistantNow />
              </Show>
              {untrack(() => props.trail?.[g().group]?.())}
            </Group>
          </Show>
        )}
      </For>
    </>
  );
}

function Setting(props: {
  setting: PluginAppSetting;
  choices?: Choice[];
  models?: MediaModel[];
  unavailable?: boolean;
  /** studio-agent runs beside Radiance, with folders of its own. */
  agent?: boolean;
  /** What a plugin's switch waits for before it can change. */
  waits?: string;
  note?: Note;
  hint?: Hint;
  /** Takes a change in place of saving it. */
  hold?: (value: PluginAppSetting["value"]) => void;
}) {
  const save = useSaveSetting();
  const [editing, setEditing] = createSignal(false);
  // Each opening starts from the stored value; the dialog stays mounted while closing.
  const [opened, setOpened] = createSignal(0);
  const s = () => props.setting;
  const label = () => names(s().key).label;
  const locked = () => !!lockReason(s());
  const waitingEnv = () => extractEnvVar(s().waiting);
  const missingEnv = () => (!s().waiting ? extractEnvVar(s().missing) : undefined);
  // A running plugin's switch links to the page holding its settings.
  const page = () => {
    const [block, plugin, field] = s().key.split(".");
    const home = block === "plugins" && field === "enabled" && value() === true && HOMES[plugin];
    return home ? `/administration/${home}` : undefined;
  };
  // Number fields report their starting value as a change; only a different one saves.
  const set = (value: PluginAppSetting["value"]) => {
    if (props.hold) props.hold(value);
    else if (value !== (s().value ?? s().default)) save.mutate({ key: s().key, value });
  };
  // A typed number saves once the field is left or Enter is pressed, within its range; − and + save at once.
  let typing = false;
  let typed: number | undefined;
  const commit = () => {
    typing = false;
    if (typed !== undefined) set(Math.min(s().max ?? Infinity, Math.max(s().min ?? 0, typed)));
    typed = undefined;
  };
  // What a hosted embedding model is sent, said before one is chosen and while one is.
  const me = useMe();
  const leaves = () =>
    s().key !== "models.embedding" || !hasPlugin(me, "cloud") || !props.models?.some((m) => m.cloud)
      ? ""
      : props.models.find((m) => m.id === s().value)?.cloud
        ? " Thumbnails, prompts and captions leave this server for the cloud provider."
        : " With a cloud model, thumbnails, prompts and captions leave this server.";
  // A setting whose label says it all has no description, and no hint unless something else needs saying.
  const said = () =>
    s().description ||
    (s().restart && !locked()) ||
    props.unavailable ||
    s().waiting ||
    missingEnv() ||
    props.waits ||
    page();
  const restartNote = () =>
    s().restart && !locked()
      ? s().writable
        ? " Saved to studio.yaml. Applies once Studio restarts."
        : " Applies once Studio restarts."
      : "";
  const hint = () =>
    said() && (
      <>
        {props.hint?.(s(), value()) ?? s().description}
        {leaves()}
        {restartNote()}
        {props.unavailable ? " Cloud models are unavailable." : ""}
        {s().waiting && !waitingEnv()
          ? ` ${s().waiting!.endsWith(".") ? s().waiting : `${s().waiting}.`}`
          : ""}
        {props.waits ? ` ${props.waits}` : ""}
        <span class="block tabular-nums empty:hidden">{props.note?.(s().key, value())}</span>
        <Show when={page()}>
          {(href) => (
            <>
              {" "}
              <TextLink href={href()} aria-label={`${label()} Settings`}>
                Settings
              </TextLink>
            </>
          )}
        </Show>
        <Show when={waitingEnv()}>
          {(env) => (
            <EnvCallout
              name={env()}
              lead="Off until"
              trail="is set in your environment, then restart Studio."
            />
          )}
        </Show>
        <Show when={missingEnv()}>
          {(env) => (
            <EnvCallout name={env()} lead="Set" trail="in your environment, then restart Studio." />
          )}
        </Show>
      </>
    );
  const value = () => s().value ?? s().default;
  // A list with choices names how many it holds, unset a model list holding every local model.
  const shown = () => {
    if (s().kind !== "list" || !props.choices) return effective(s(), !!props.agent);
    const set = Array.isArray(s().value) ? (s().value as string[]) : [];
    const chosen = set.length || (props.models?.filter((m) => !m.cloud).length ?? 0);
    return `${chosen} of ${props.choices.length}`;
  };
  // A value set here that differs from the default; read-only file values and required off-plugin fields keep theirs.
  const diverged = () =>
    (s().source === "app" || (s().source === "file" && !!s().writable)) &&
    !s().required &&
    !props.waits &&
    JSON.stringify(s().value) !== JSON.stringify(s().default ?? null);
  const putBack = () => save.mutate({ key: s().key, value: null });
  const modelName = useModelNameOrId();
  // A model the setting doesn't offer still reads by its name, as another setting may name it.
  const named = (models: MediaModel[], id: string) =>
    models.find((m) => m.id === id)?.name ?? presetName(id) ?? modelName(id);
  // A default among the choices reads as its choice does.
  const unset = () => {
    const named = props.choices?.find((c) => c.value === s().default)?.label;
    return named ? `Default · ${named}` : effective({ ...s(), value: null }, !!props.agent);
  };
  return (
    <Locked why={lockReason(s())}>
      <Show
        when={s().kind === "switch"}
        fallback={
          <Row
            label={label()}
            hint={hint()}
            stack={s().kind !== "number" || s().key === "server.port" || diverged()}
            onDefault={diverged() ? putBack : undefined}
          >
            <Show
              when={s().kind === "number"}
              fallback={
                <Show
                  when={props.choices && s().kind === "text"}
                  fallback={
                    <>
                      <RowValue text={shown()} />
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={locked()}
                        onClick={() => {
                          setOpened((n) => n + 1);
                          setEditing(true);
                        }}
                      >
                        Edit
                      </Button>
                    </>
                  }
                >
                  <Show
                    when={props.models}
                    fallback={
                      <Show
                        when={s().options === "timezone"}
                        fallback={
                          <Show
                            when={s().options === "hours"}
                            fallback={
                              <Select
                                hideLabel
                                label={label()}
                                disabled={locked()}
                                value={typeof s().value === "string" ? (s().value as string) : NONE}
                                options={[{ value: NONE, label: unset() }, ...props.choices!]}
                                onChange={(v) => set(v === NONE ? null : v)}
                              />
                            }
                          >
                            <HoursSelect
                              label={label()}
                              value={(value() ?? undefined) as string | undefined}
                              inherited={s().default ? undefined : s().effective}
                              disabled={locked()}
                              onChange={set}
                            />
                          </Show>
                        }
                      >
                        <ZoneSelect
                          label={label()}
                          zones={props.choices!}
                          value={typeof s().value === "string" ? (s().value as string) : undefined}
                          unset={unset()}
                          disabled={locked()}
                          onChange={(zone) => set(zone ?? null)}
                        />
                      </Show>
                    }
                  >
                    {(models) => (
                      <ModelSelect
                        label={label()}
                        models={models()}
                        value={typeof s().value === "string" ? (s().value as string) : undefined}
                        unset={
                          typeof s().default === "string" && s().default
                            ? `Default · ${named(models(), s().default as string)}`
                            : s().effective
                              ? `Default · ${named(models(), s().effective!)}`
                              : "None"
                        }
                        disabled={locked()}
                        onChange={(id) => set(id ?? null)}
                      />
                    )}
                  </Show>
                </Show>
              }
            >
              <div
                class="contents"
                onInput={() => (typing = true)}
                onFocusOut={commit}
                onKeyDown={(e) => e.key === "Enter" && commit()}
              >
                <Stepper
                  label={label()}
                  value={Number(value() ?? 0)}
                  min={s().min ?? 0}
                  max={s().max ?? Number.MAX_SAFE_INTEGER}
                  format={s().key === "server.port" ? { useGrouping: false } : undefined}
                  disabled={locked()}
                  onChange={(v) => (typing ? (typed = v) : set(v))}
                />
              </div>
            </Show>
          </Row>
        }
      >
        <SwitchRow
          label={label()}
          hint={hint()}
          checked={value() === true}
          disabled={locked() || !!props.waits || !!missingEnv()}
          onChange={set}
          onDefault={diverged() ? putBack : undefined}
        />
      </Show>
      <Show when={opened()} keyed>
        {(_run) => (
          <EditSetting
            open={editing()}
            setting={s()}
            label={label()}
            choices={props.choices}
            models={props.models}
            onClose={() => setEditing(false)}
          />
        )}
      </Show>
    </Locked>
  );
}

/** Whether anyone is here, and the model Studio's background work uses now. */
function AssistantNow() {
  const status = useQuery(() => ({ ...settingsQueries.assistant(), refetchInterval: 60_000 }));
  const modelName = useModelNameOrId();
  const facts = (): Stat[] => {
    const now = status.data;
    if (!now?.model) return [];
    return [
      ["Now", now.away ? "Away" : "Here"],
      ["Model", now.name || modelName(now.model)],
      ["Tasks Done Today", now.away ? String(now.done) : undefined],
    ];
  };
  return (
    <Show when={facts().length}>
      <div class="px-4 py-2">
        <Stats stats={facts()} />
      </div>
    </Show>
  );
}
