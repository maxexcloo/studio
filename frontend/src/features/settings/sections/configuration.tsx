import { createMemo, createSignal, For, Show } from "solid-js";

import type { HttpapiAppSetting } from "../../../api/types.gen";
import { useRevealed } from "../../../lib/reveal";
import { useRestart } from "../../../queries/admin";
import { hasPlugin, useAppSettings, useMe, useSaveSetting } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Select, type Choice } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { SearchField } from "../../../ui/text-field";
import { keyTitle as title, Locked } from "../form";
import { useSettingChoices } from "./config-choices";
import { EditSetting } from "./config-edit";

/** A setting's group (its plugin or block; Studio for top-level keys) and its label within it. */
const names = (key: string) => {
  const parts = key.split(".");
  if (parts[0] === "plugins") return { group: title([parts[1]]), label: title(parts.slice(2)) };
  if (parts.length === 1) return { group: "Studio", label: title(parts) };
  return { group: title([parts[0]]), label: title(parts.slice(1)) };
};
/** A value as text, for settings without a control of their own. */
const shown = (s: HttpapiAppSetting) => {
  const v = s.value ?? s.default;
  if (v === undefined || v === null) return "Not Set";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "None";
  return String(v);
};
const NONE = "unset";

/** The section each block's settings show in, by key prefix; a plugin's only while it runs. The rest stay in Configuration. */
const HOMES: Record<string, string> = {
  agent: "workers",
  assistant: "studio-defaults",
  background: "upkeep",
  generation: "workers",
  models: "upkeep",
  "plugins.civitai": "browse",
  "plugins.reddit": "browse",
  radiance: "workers",
};
function useHome() {
  const me = useMe();
  return (key: string) => {
    const [block, plugin] = key.split(".");
    if (block !== "plugins") return HOMES[block];
    return hasPlugin(me, plugin) ? HOMES[`plugins.${plugin}`] : undefined;
  };
}

/** Configuration: Studio's settings without a section of their own; search finds every setting. A value in studio.yaml wins and shows locked. */
export default function Configuration() {
  const [q, setQ] = createSignal("");
  const home = useHome();
  return (
    <>
      <SearchField label="Search Settings" value={q()} onChange={setQ} />
      <Settings
        search
        match={(s) =>
          q().trim()
            ? `${names(s.key).group} ${names(s.key).label} ${s.description}`
                .toLowerCase()
                .includes(q().trim().toLowerCase())
            : !home(s.key)
        }
      />
    </>
  );
}

/** Browse: the settings of Civitai and Reddit, whichever run. */
export const Browse = () => <Placed section="browse" />;

/** The settings that show in a section, under a heading for each block. */
export function Placed(props: { section: string; titled?: boolean }) {
  const home = useHome();
  return <Settings titled={props.titled} match={(s) => home(s.key) === props.section} />;
}

function Settings(props: {
  match: (s: HttpapiAppSetting) => boolean;
  /** Says so when nothing matches. */
  search?: boolean;
  /** Heads even a lone group, for settings shown among a section's own. */
  titled?: boolean;
}) {
  const settings = useAppSettings();
  const restart = useRestart();
  const choices = useSettingChoices(() => settings.data ?? []);
  const [restarting, setRestarting] = createSignal(false);
  const groups = createMemo(() => {
    const shown = (settings.data ?? []).filter(props.match);
    const order = (s: HttpapiAppSetting) => (s.key.endsWith(".enabled") ? "" : names(s.key).label);
    return [...new Set(shown.map((s) => names(s.key).group))]
      .sort((a, b) => a.localeCompare(b))
      .map((group) => ({
        group,
        list: shown
          .filter((s) => names(s.key).group === group)
          .sort((a, b) => order(a).localeCompare(order(b))),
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
          <Group title={props.titled || groups().length > 1 ? g().group : undefined}>
            <For each={shown.rows(g())} keyed={(s) => s.key}>
              {(s) => (
                <Setting
                  setting={s()}
                  choices={choices().choices.get(s().key)}
                  unavailable={choices().unavailable.has(s().key)}
                />
              )}
            </For>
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

function Setting(props: { setting: HttpapiAppSetting; choices?: Choice[]; unavailable?: boolean }) {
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
                      <span class="min-w-0 truncate text-sm text-muted md:max-w-40">
                        {shown(s())}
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
                  <Select
                    label={label()}
                    disabled={locked()}
                    value={typeof s().value === "string" ? (s().value as string) : NONE}
                    options={[{ value: NONE, label: "Not Set" }, ...props.choices!]}
                    onChange={(v) => set(v === NONE ? null : v)}
                  />
                </Show>
              }
            >
              <Stepper
                label={label()}
                value={Number(value() ?? 0)}
                min={s().min ?? 0}
                max={s().max ?? Number.MAX_SAFE_INTEGER}
                disabled={locked()}
                onChange={set}
              />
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
            onClose={() => setEditing(false)}
          />
        )}
      </Show>
    </>
  );
}
