import { useQuery } from "@tanstack/solid-query";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { HttpapiAppSetting, StoreProvider } from "../../../api/types.gen";
import { settingsQueries } from "../../../data/core";
import { useRevealed } from "../../../lib/reveal";
import { matches } from "../../../lib/search";
import { useRestart, useSaveWorkDefaults } from "../../../queries/admin";
import { modelName, useModels, type MediaModel } from "../../../queries/models";
import {
  hasPlugin,
  useAppSettings,
  useMe,
  useSaveSetting,
  useStudioDefaults,
} from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { GroupedPicker } from "../../../ui/grouped-picker";
import { familyOrder } from "../../../ui/menu-items";
import { Choice as PickerChoice, PickerChip } from "../../../ui/picker-chip";
import { Row } from "../../../ui/row";
import { Segmented } from "../../../ui/segmented";
import { Select, type Choice } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { SearchField } from "../../../ui/text-field";
import { keyTitle as title, Locked } from "../form";
import { ModelSelect } from "../model-select";
import { useSettingChoices } from "./config-choices";
import { EditSetting } from "./config-edit";

/** Labels that say more than a setting's key. */
const LABELS: Record<string, string> = {
  "assistant.model": "While You're Here",
  "assistant.away-model": "While You're Away",
};
/** The model settings Studio fills by itself while unset; the rest do nothing unset. */
const AUTOMATIC = new Set(["assistant.model", "assistant.away-model"]);
/** Group titles that say more than a block's key. */
const BLOCKS: Record<string, string> = { background: "Schedule" };
/** A setting's group (its plugin or block; Studio for top-level keys) and its label within it. */
const names = (key: string) => {
  const parts = key.split(".");
  if (LABELS[key]) return { group: title([parts[0]]), label: LABELS[key] };
  if (parts[0] === "plugins")
    return parts[2] === "enabled"
      ? { group: "Plugins", label: title([parts[1]]) }
      : { group: title([parts[1]]), label: title(parts.slice(2)) };
  if (parts.length === 1) return { group: "Studio", label: title(parts) };
  return { group: BLOCKS[parts[0]] ?? title([parts[0]]), label: title(parts.slice(1)) };
};
/** Long text cut in the middle, so both ends stay readable. */
const middle = (text: string) =>
  text.length > 40 ? `${text.slice(0, 18)}…${text.slice(-18)}` : text;
/** A value as text: what is set, else what Studio uses in its place. */
const effective = (s: HttpapiAppSetting, agent: boolean) => {
  const text = (v: unknown) => (Array.isArray(v) ? v.join(", ") : String(v));
  const set = Array.isArray(s.value) ? s.value.length > 0 : s.value != null && s.value !== "";
  if (set) return text(s.value);
  if (s.default != null && s.default !== "" && !(Array.isArray(s.default) && !s.default.length))
    return `Default · ${text(s.default)}`;
  // studio-agent beside Radiance keeps its own folders, which one too old to report leaves unnamed.
  if (s.effective) return `Default · ${s.effective}`;
  if (agent && s.key.startsWith("agent.")) return "From studio-agent";
  return "None";
};
const NONE = "unset";

/** The section a block's settings show in, by key prefix; the rest stay in Configuration. */
const HOMES: Record<string, string> = {
  agent: "workers",
  background: "upkeep",
  gallery: "upkeep",
  radiance: "workers",
};
/** The section a setting shows in: model choices in Models, a plugin's only while it runs. */
function usePlace() {
  const me = useMe();
  return (s: HttpapiAppSetting) => {
    const [block, plugin, field] = s.key.split(".");
    if (block === "plugins" && field === "enabled") return "configuration";
    if (block === "plugins" && !hasPlugin(me, plugin)) return undefined;
    if (s.needs && !hasPlugin(me, s.needs)) return undefined;
    if (s.options?.startsWith("models:")) return "models";
    return HOMES[block] ?? "configuration";
  };
}

/** Configuration: the plugins and the settings without a section of their own; search finds every setting. A value in studio.yaml wins and shows locked. */
export default function Configuration() {
  const [q, setQ] = createSignal("");
  const place = usePlace();
  return (
    <>
      <SearchField label="Search Settings" value={q()} onChange={setQ} />
      <Settings
        search
        match={(s) =>
          q().trim()
            ? !!place(s) &&
              `${names(s.key).group} ${names(s.key).label} ${s.description}`
                .toLowerCase()
                .includes(q().trim().toLowerCase())
            : place(s) === "configuration"
        }
      />
    </>
  );
}

/** The settings that show in a section, under a heading for each block. */
export function Placed(props: {
  section: string;
  titled?: boolean;
  hint?: string;
  groupOf?: (key: string) => string;
}) {
  const place = usePlace();
  return (
    <Settings
      titled={props.titled}
      hint={props.hint}
      groupOf={props.groupOf}
      match={(s) => place(s) === props.section}
    />
  );
}

function Settings(props: {
  match: (s: HttpapiAppSetting) => boolean;
  /** Says so when nothing matches. */
  search?: boolean;
  /** Heads even a lone group, for settings shown among a section's own. */
  titled?: boolean;
  hint?: string;
  /** Each setting's group, by default its plugin or block. */
  groupOf?: (key: string) => string;
}) {
  const settings = useAppSettings();
  const restart = useRestart();
  const choices = useSettingChoices(() => settings.data ?? []);
  const [restarting, setRestarting] = createSignal(false);
  const agent = () => !!settings.data?.find((s) => s.key === "agent.url")?.value;
  const groups = createMemo(() => {
    const shown = (settings.data ?? []).filter(props.match);
    const groupOf = (s: HttpapiAppSetting) => props.groupOf?.(s.key) ?? names(s.key).group;
    // Plugins lead, then the rest A–Z.
    const rank = (g: string) => (g === "Plugins" ? 0 : 1);
    return [...new Set(shown.map(groupOf))]
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
      .map((group) => ({
        group,
        list: shown
          .filter((s) => groupOf(s) === group)
          .sort((a, b) => names(a.key).label.localeCompare(names(b.key).label)),
      }));
  });
  const shown = useRevealed(groups, (g) => g.list);
  return (
    <>
      {/* Keyed by name, as the groups are rebuilt on every change and must not remount their fields. */}
      <For
        each={shown.groups()}
        keyed={(g) => g.group}
        fallback={props.search && <Empty>No settings match.</Empty>}
      >
        {(g) => (
          <Group
            title={props.titled || groups().length > 1 ? g().group : undefined}
            hint={props.hint}
          >
            <For each={shown.rows(g())} keyed={(s) => s.key}>
              {(s) => (
                <Setting
                  setting={s()}
                  choices={choices().choices.get(s().key)}
                  models={choices().models.get(s().key)}
                  unavailable={choices().unavailable.has(s().key)}
                  agent={agent()}
                />
              )}
            </For>
            <Show when={g().group === "Assistant"}>
              <AssistantNow />
            </Show>
            {/* Among Dream's own settings, not its models in Settings › Admin › Models. */}
            <Show when={g().group === "Dream" && !props.groupOf}>
              <DreamProviders />
            </Show>
          </Group>
        )}
      </For>
      <Show when={groups().some((g) => g.list.some((s) => s.restart))}>
        <Group>
          <Row label="Restart Studio" hint="Applies changed settings.">
            <Button size="sm" variant="secondary" onClick={() => setRestarting(true)}>
              Restart
            </Button>
          </Row>
        </Group>
      </Show>
      <Confirm
        open={restarting()}
        onOpenChange={setRestarting}
        title="Restart Studio"
        action="Restart"
        onConfirm={() => restart.mutate()}
      >
        Studio is back in a few seconds with the changed settings. Unfinished work then resumes.
      </Confirm>
    </>
  );
}

function Setting(props: {
  setting: HttpapiAppSetting;
  choices?: Choice[];
  models?: MediaModel[];
  unavailable?: boolean;
  /** studio-agent runs beside Radiance, with folders of its own. */
  agent?: boolean;
}) {
  const save = useSaveSetting();
  const [editing, setEditing] = createSignal(false);
  // Each opening starts from the stored value; the dialog stays mounted while closing.
  const [opened, setOpened] = createSignal(0);
  const s = () => props.setting;
  const label = () => names(s().key).label;
  const locked = () => s().source === "file";
  // Number fields report their starting value as a change; only a different one saves.
  const set = (value: HttpapiAppSetting["value"]) => {
    if (value !== (s().value ?? s().default)) save.mutate({ key: s().key, value });
  };
  // A typed number saves once the field is left or Enter is pressed, within its range; − and + save at once.
  let typing = false;
  let typed: number | undefined;
  const commit = () => {
    typing = false;
    if (typed !== undefined) set(Math.min(s().max ?? Infinity, Math.max(s().min ?? 0, typed)));
    typed = undefined;
  };
  const hint = () => (
    <>
      {s().description}
      {s().restart && !locked() ? " Applies once Studio restarts." : ""}
      {props.unavailable ? " Cloud models are unavailable." : ""}
      <Show when={locked()}>
        {" "}
        <Locked />
      </Show>
    </>
  );
  const value = () => s().value ?? s().default;
  const unset = () => effective({ ...s(), value: null }, !!props.agent);
  return (
    <>
      <Show
        when={s().kind === "switch"}
        fallback={
          <Row label={label()} hint={hint()} stack={s().kind !== "number"}>
            <Show
              when={s().kind === "number"}
              fallback={
                <Show
                  when={props.choices && s().kind === "text"}
                  fallback={
                    <>
                      <span
                        class="min-w-0 truncate text-sm text-muted md:max-w-80"
                        title={effective(s(), !!props.agent)}
                      >
                        {middle(effective(s(), !!props.agent))}
                      </span>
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
                          <Select
                            label={label()}
                            disabled={locked()}
                            value={typeof s().value === "string" ? (s().value as string) : NONE}
                            options={[{ value: NONE, label: unset() }, ...props.choices!]}
                            onChange={(v) => set(v === NONE ? null : v)}
                          />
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
                            ? `Default · ${models().find((m) => m.id === s().default)?.name ?? s().default}`
                            : AUTOMATIC.has(s().key)
                              ? "Automatic"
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
          disabled={locked()}
          onChange={set}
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
    </>
  );
}

/** A time zone setting: a search over the zones under their regions; Use Default clears a chosen one. */
function ZoneSelect(props: {
  label: string;
  zones: Choice[];
  value?: string;
  unset: string;
  disabled?: boolean;
  onChange: (zone: string | undefined) => void;
}) {
  const groups = (q: string) => {
    const find = q.trim().toLowerCase();
    const regions = new Map<string, Choice[]>();
    for (const z of props.zones) {
      if (!matches(z.label, find)) continue;
      const region = z.value.includes("/") ? z.value.split("/")[0] : "Other";
      regions.set(region, [...(regions.get(region) ?? []), z]);
    }
    return [...regions].sort(([a], [b]) => familyOrder(a, b));
  };
  return (
    <PickerChip
      label={props.label}
      tall
      shrink
      disabled={props.disabled}
      useDefault={{ differs: !!props.value, reset: () => props.onChange(undefined) }}
      text={props.zones.find((z) => z.value === props.value)?.label ?? props.unset}
    >
      {(close) => (
        <GroupedPicker
          label="Search Time Zones"
          groups={groups}
          id={(z) => z.value}
          empty="No time zones match."
        >
          {(z) => (
            <PickerChoice
              on={props.value === z().value}
              onClick={() => {
                props.onChange(z().value);
                close();
              }}
            >
              {z().label}
            </PickerChoice>
          )}
        </GroupedPicker>
      )}
    </PickerChip>
  );
}

/** Where Dream makes images and videos, among Dream's settings while Cloud runs too. */
function DreamProviders() {
  const me = useMe();
  const work = useStudioDefaults();
  const save = useSaveWorkDefaults();
  const provider = (label: string, key: "dreamImageProvider" | "dreamVideoProvider") => (
    <Row
      label={label}
      hint={`Where Dream makes its ${label.toLowerCase()}: on Radiance or in the cloud.`}
      stack
    >
      <Segmented<StoreProvider>
        label={label}
        value={work.data![key]}
        onChange={(value) => save.mutate({ ...work.data!, [key]: value })}
        options={[
          { value: "radiance", label: "Radiance" },
          { value: "cloud", label: "Cloud" },
        ]}
      />
    </Row>
  );
  return (
    <Show when={work.data && hasPlugin(me, "cloud")}>
      {provider("Images", "dreamImageProvider")}
      {provider("Videos", "dreamVideoProvider")}
    </Show>
  );
}

/** Whether anyone is here, and the model Studio's background work uses now. */
function AssistantNow() {
  const status = useQuery(() => ({ ...settingsQueries.assistant(), refetchInterval: 60_000 }));
  const models = useModels();
  const line = () => {
    const now = status.data;
    if (!now?.model) return undefined;
    const name = now.name || modelName(models.data, now.model);
    return now.away
      ? `Now: Away · ${name} · ${now.done} ${now.done === 1 ? "task" : "tasks"} done today`
      : `Now: Here · ${name}`;
  };
  return (
    <Show when={line()}>
      <p class="px-4 py-2 text-xs text-muted">{line()}</p>
    </Show>
  );
}
