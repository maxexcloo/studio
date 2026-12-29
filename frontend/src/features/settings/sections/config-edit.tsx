import { createSignal, createUniqueId, Show, untrack } from "solid-js";

import type { PluginAppSetting } from "../../../api/types.gen";
import { useTextCredits } from "../../../queries/admin";
import type { MediaModel } from "../../../queries/models";
import { useSaveSetting } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { ManyPicker, SelectAll } from "../../../ui/many-picker";
import { DialogFooter, Modal } from "../../../ui/modal";
import { type Choice } from "../../../ui/select";
import { TextArea, TextField } from "../../../ui/text-field";
import { Dot } from "../../composer/model-list";
import { modelGroups } from "./model-groups";

/** Edit for a text or list setting: Save stores the value and Use Default clears a stored one. */
export function EditSetting(props: {
  open: boolean;
  setting: PluginAppSetting;
  label: string;
  choices?: Choice[];
  /** The choices as models, listed as model pickers list them. */
  models?: MediaModel[];
  onClose: () => void;
}) {
  const save = useSaveSetting();
  const s = () => props.setting;
  const list = () => s().kind === "list";
  const stored = () => (Array.isArray(s().value) ? (s().value as string[]) : []);
  const [text, setText] = createSignal(
    Array.isArray(s().value) ? stored().join("\n") : String(s().value ?? ""),
  );
  // Unset, a model list is every local model, so those start ticked.
  const [picked, setPicked] = createSignal<string[]>(
    untrack(() =>
      stored().length || !props.models
        ? stored()
        : props.models.filter((m) => !m.cloud).map((m) => m.id),
    ),
  );
  // Dream makes no cloud work where the provider reports no quota.
  const cloud = () => !!props.models?.some((m) => m.cloud);
  const credits = useTextCredits();
  const noQuota = () =>
    cloud() && credits.isSuccess && !credits.data?.providers?.some((p) => p.used !== undefined);
  const value = () =>
    list()
      ? props.choices
        ? picked()
        : text()
            .split("\n")
            .map((v) => v.trim())
            .filter(Boolean)
      : text().trim() || null;
  const form = createUniqueId();
  const offered = () => props.choices?.map((c) => c.value) ?? [];
  const groups = (q: string): (readonly [string, Choice[]])[] => {
    const find = q.trim().toLowerCase();
    const matching = (c: Choice) => c.label.toLowerCase().includes(find);
    if (!props.models) return [["", (props.choices ?? []).filter(matching)]];
    return modelGroups(props.models, noQuota())
      .map(
        ([group, models]) =>
          [group, models.map((m) => ({ value: m.id, label: m.name })).filter(matching)] as const,
      )
      .filter(([, items]) => items.length);
  };
  const state = (id: string) => props.models?.find((m) => m.id === id)?.state ?? "";
  const run = (v: ReturnType<typeof value>) =>
    void save.mutate({ key: s().key, value: v }).then(
      () => props.onClose(),
      () => {},
    );
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={props.label}
      size="md"
      actions={
        <Show when={list() && props.choices?.length}>
          <SelectAll value={picked()} ids={offered()} onChange={setPicked} />
        </Show>
      }
      footer={
        <DialogFooter
          leading={
            <Show when={s().source === "app" || (s().source === "file" && !!s().writable)}>
              <Button variant="secondary" disabled={save.isPending} onClick={() => run(null)}>
                Use Default
              </Button>
            </Show>
          }
        >
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" form={form} pending={save.isPending}>
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        class="flex flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          run(value());
        }}
      >
        <Show
          when={list() && props.choices}
          fallback={
            <Show
              when={list()}
              fallback={
                <div class="space-y-2">
                  <TextField
                    label={props.label}
                    hideLabel
                    placeholder={s().key.endsWith("-env") ? "STUDIO_API_KEY" : undefined}
                    value={text()}
                    onChange={setText}
                  />
                  <Show when={s().key.endsWith("-env")}>
                    <p class="text-xs text-muted">
                      Enter the environment variable name holding the secret. Secret values are
                      never written to disk.
                    </p>
                  </Show>
                </div>
              }
            >
              <TextArea
                hideLabel
                label={props.label}
                value={text()}
                onChange={setText}
                rows={3}
                placeholder="One per line"
              />
            </Show>
          }
        >
          <ManyPicker
            label={props.models ? "Search Models" : "Search"}
            groups={groups}
            id={(c) => c.value}
            value={picked()}
            onChange={setPicked}
            empty={props.choices?.length ? "No Matches" : "Nothing to Choose"}
          >
            {(c) => (
              <span class="flex items-center gap-2">
                <Show when={props.models}>
                  <Dot state={state(c().value)} />
                </Show>
                <span class="truncate">{c().label}</span>
              </span>
            )}
          </ManyPicker>
        </Show>
        <p class="mt-3 text-xs text-muted">
          {s().writable ? "Saves to studio.yaml." : "Saves in Studio settings."}
          <Show when={s().envVar}>
            {(env) => (
              <>
                {" "}
                Override with <code class="font-mono text-foreground select-text">{env()}</code>.
              </>
            )}
          </Show>
        </p>
      </form>
    </Modal>
  );
}
