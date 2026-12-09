import { Search } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { HttpapiAppSetting } from "studio-web/types";

import { useAppSettings, useRestart, useSaveSetting } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Icon } from "../../../ui/icon";
import { Modal } from "../../../ui/modal";
import { Select } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { SwitchRow } from "../../../ui/switch";
import { TextField } from "../../../ui/text-field";
import { Group, Locked, Row } from "../form";

const ACRONYMS: Record<string, string> = { Api: "API", Nsfw: "NSFW", Url: "URL" };
/** "generation.retryFailed" → "Retry Failed". */
const label = (key: string) =>
  key
    .split(".")
    .at(-1)!
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .split(" ")
    .map((w) => ACRONYMS[w] ?? w)
    .join(" ");
const heading = (key: string) => label(key.split(".")[0]);
const [restartNeeded, setRestartNeeded] = createSignal(false);

/** Configuration: Studio's settings A–Z. A value in studio.yaml wins and shows locked here. */
export default function Configuration() {
  const [q, setQ] = createSignal("");
  return (
    <>
      <TextField
        label="Search Settings"
        hideLabel
        placeholder="Search settings"
        icon={<Icon of={Search} />}
        inputmode="search"
        value={q()}
        onChange={setQ}
      />
      <Settings
        match={(s) => `${s.key} ${s.description}`.toLowerCase().includes(q().toLowerCase())}
      />
    </>
  );
}
export const Reddit = () => <Settings match={(s) => s.key.startsWith("reddit.")} />;
export const Civitai = () => <Settings match={(s) => s.key.startsWith("civitai.")} />;

function Settings(props: { match: (s: HttpapiAppSetting) => boolean }) {
  const settings = useAppSettings();
  const restart = useRestart();
  const groups = createMemo(() => {
    const shown = (settings.data ?? [])
      .filter(props.match)
      .sort((a, b) => a.key.localeCompare(b.key));
    return [...new Set(shown.map((s) => heading(s.key)))].map((title) => ({
      title,
      list: shown.filter((s) => heading(s.key) === title),
    }));
  });
  return (
    <>
      <Show when={restartNeeded()}>
        <div class="flex items-center justify-between gap-3 rounded-lg border border-border px-4 py-3 text-sm">
          <span>Some changes apply after Studio restarts.</span>
          <Button
            size="sm"
            onClick={() => {
              restart.mutate();
              setRestartNeeded(false);
            }}
            disabled={restart.isPending}
          >
            Restart Studio
          </Button>
        </div>
      </Show>
      <For
        each={groups()}
        fallback={<p class="py-8 text-center text-sm text-muted">No settings match.</p>}
      >
        {(g) => (
          <Group title={g.title}>
            <For each={g.list}>{(s) => <Setting setting={s} />}</For>
          </Group>
        )}
      </For>
    </>
  );
}

function Setting(props: { setting: HttpapiAppSetting }) {
  const save = useSaveSetting();
  const [editing, setEditing] = createSignal(false);
  const s = () => props.setting;
  const locked = () => s().source === "file";
  const set = (value: string | number | boolean) => {
    save.mutate({ key: s().key, value });
    if (s().restart) setRestartNeeded(true);
  };
  const hint = () =>
    `${s().description}${s().restart && !locked() ? " Applies after a restart." : ""}`;
  return (
    <Show
      when={!locked()}
      fallback={
        <Row
          label={label(s().key)}
          hint={
            <>
              <span class="block">{hint()}</span>
              <Locked />
            </>
          }
        >
          <span class="max-w-40 truncate text-sm text-muted">{String(s().value)}</span>
        </Row>
      }
    >
      <Show
        when={s().kind === "bool"}
        fallback={
          <Row label={label(s().key)} hint={hint()}>
            <Show
              when={s().kind === "enum"}
              fallback={
                <Show
                  when={s().kind === "int" && (s().max ?? 0) <= 1000}
                  fallback={
                    <>
                      <span class="max-w-40 truncate text-sm text-muted">{String(s().value)}</span>
                      <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                        Edit…
                      </Button>
                    </>
                  }
                >
                  <Stepper
                    label={label(s().key)}
                    value={s().value as number}
                    min={s().min ?? 0}
                    max={s().max ?? 1000}
                    onChange={set}
                  />
                </Show>
              }
            >
              <Select
                class="w-40"
                label={label(s().key)}
                value={String(s().value)}
                options={s().options!.split(",")}
                onChange={set}
              />
            </Show>
          </Row>
        }
      >
        <SwitchRow
          label={label(s().key)}
          hint={hint()}
          checked={s().value as boolean}
          onChange={set}
        />
      </Show>
      <Modal
        open={editing()}
        onOpenChange={setEditing}
        title={label(s().key)}
        class="w-[min(28rem,calc(100vw-2rem))]"
      >
        <EditValue
          setting={s()}
          onSave={(v) => {
            set(v);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </Modal>
    </Show>
  );
}

function EditValue(props: {
  setting: HttpapiAppSetting;
  onSave: (v: string | number) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = createSignal(() => String(props.setting.value));
  const int = () => props.setting.kind === "int";
  const valid = () =>
    !int() ||
    (Number.isInteger(Number(value())) &&
      Number(value()) >= (props.setting.min ?? -Infinity) &&
      Number(value()) <= (props.setting.max ?? Infinity));
  return (
    <form
      class="space-y-4 px-6 pb-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid()) props.onSave(int() ? Number(value()) : value());
      }}
    >
      <TextField
        label={props.setting.kind === "secret" ? "Environment Variable" : "Value"}
        value={value()}
        onChange={setValue}
        inputmode={int() ? "numeric" : "text"}
      />
      <p class="text-xs text-muted">
        {props.setting.description}
        {int() ? ` Between ${props.setting.min} and ${props.setting.max}.` : ""}
      </p>
      <div class="flex justify-end gap-2">
        <Button variant="tertiary" onClick={() => props.onCancel()}>
          Cancel
        </Button>
        <Button type="submit" disabled={!valid()}>
          Save
        </Button>
      </div>
    </form>
  );
}
