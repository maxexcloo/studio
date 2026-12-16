import { Search } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { HttpapiAppSetting } from "../../../api/types.gen";
import { useRestart } from "../../../queries/admin";
import { useAppSettings, useSaveSetting } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Empty } from "../../../ui/empty";
import { Group } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { Row } from "../../../ui/row";
import { Select, type Choice } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { TextField } from "../../../ui/text-field";
import { Locked } from "../form";
import { useSettingChoices } from "./config-choices";
import { EditSetting } from "./config-edit";

/** Words a key spells differently from its label. */
const WORDS: Record<string, string> = {
  api: "API",
  dir: "Directory",
  id: "ID",
  lora: "LoRA",
  loras: "LoRAs",
  mcp: "MCP",
  url: "URL",
};
const title = (words: string[]) =>
  words
    .flatMap((w) => w.split("-"))
    .map((w) => WORDS[w] ?? w[0].toUpperCase() + w.slice(1))
    .join(" ");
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

/** Configuration: Studio's settings, grouped by plugin or block. A value in studio.yaml wins and shows locked. */
export default function Configuration() {
  const [q, setQ] = createSignal("");
  return (
    <>
      <TextField
        label="Search Settings"
        hideLabel
        placeholder="Search Settings"
        icon={<Icon of={Search} />}
        inputmode="search"
        value={q()}
        onChange={setQ}
      />
      <Settings
        match={(s) =>
          `${names(s.key).group} ${names(s.key).label} ${s.description}`
            .toLowerCase()
            .includes(q().toLowerCase())
        }
      />
    </>
  );
}
export const Reddit = () => <Settings match={(s) => s.key.startsWith("plugins.reddit.")} />;
export const Civitai = () => <Settings match={(s) => s.key.startsWith("plugins.civitai.")} />;

function Settings(props: { match: (s: HttpapiAppSetting) => boolean }) {
  const settings = useAppSettings();
  const restart = useRestart();
  const choices = useSettingChoices(() => settings.data ?? []);
  const [restarting, setRestarting] = createSignal(false);
  // A plugin's own page already names its one group.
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
  return (
    <>
      {/* Keyed by name, as the groups are rebuilt on every change and must not remount their fields. */}
      <For each={groups()} keyed={(g) => g.group} fallback={<Empty>No settings match.</Empty>}>
        {(g) => (
          <Group title={groups().length > 1 ? g().group : undefined}>
            <For each={g().list} keyed={(s) => s.key}>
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
          <Row label="Restart Studio" hint="Starts Studio again so changed settings apply.">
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
        Studio stops for a few seconds and starts again with the changed settings. Unfinished work
        carries on once it is back.
      </Confirm>
    </>
  );
}

function Setting(props: { setting: HttpapiAppSetting; choices?: Choice[]; unavailable?: boolean }) {
  const save = useSaveSetting();
  const [editing, setEditing] = createSignal(false);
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
          <Row label={label()} hint={hint()} stack={!!props.choices && s().kind === "text"}>
            <Show
              when={s().kind === "number"}
              fallback={
                <Show
                  when={props.choices && s().kind === "text"}
                  fallback={
                    <>
                      <span class="max-w-40 truncate text-sm text-muted">{shown(s())}</span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={locked()}
                        onClick={() => setEditing(true)}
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
      <Show when={editing()}>
        <EditSetting
          setting={s()}
          label={label()}
          choices={props.choices}
          onClose={() => setEditing(false)}
        />
      </Show>
    </>
  );
}
