import { createSignal, createUniqueId, For, Show } from "solid-js";

import type { HttpapiAppSetting } from "../../../api/types.gen";
import { useSaveSetting } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Checkbox } from "../../../ui/checkbox";
import { Empty } from "../../../ui/empty";
import { DialogFooter, Modal } from "../../../ui/modal";
import { type Choice } from "../../../ui/select";
import { TextArea, TextField } from "../../../ui/text-field";

/** Edit for a text or list setting: Save stores the value and Use Default clears a stored one. */
export function EditSetting(props: {
  open: boolean;
  setting: HttpapiAppSetting;
  label: string;
  choices?: Choice[];
  onClose: () => void;
}) {
  const save = useSaveSetting();
  const s = () => props.setting;
  const list = () => s().kind === "list";
  const [text, setText] = createSignal(
    Array.isArray(s().value) ? (s().value as string[]).join("\n") : String(s().value ?? ""),
  );
  const [picked, setPicked] = createSignal<string[]>(
    Array.isArray(s().value) ? (s().value as string[]) : [],
  );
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
      footer={
        <DialogFooter
          leading={
            <Show when={s().source === "app"}>
              <Button variant="secondary" disabled={save.isPending} onClick={() => run(null)}>
                Use Default
              </Button>
            </Show>
          }
        >
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={save.isPending}>
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        class="space-y-4"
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
                <TextField label={props.label} hideLabel value={text()} onChange={setText} />
              }
            >
              <TextArea label={props.label} value={text()} onChange={setText} rows={3} />
            </Show>
          }
        >
          {(choices) => (
            <div class="max-h-64 space-y-0.5 overflow-y-auto">
              <For each={choices()} fallback={<Empty>Nothing to choose.</Empty>}>
                {(c) => (
                  <Checkbox
                    label={c.label}
                    checked={picked().includes(c.value)}
                    onChange={(on) =>
                      setPicked((p) => (on ? [...p, c.value] : p.filter((v) => v !== c.value)))
                    }
                  />
                )}
              </For>
            </div>
          )}
        </Show>
        <p class="text-xs text-muted">
          {s().description}
          {list() && !props.choices ? " One per line." : ""}
        </p>
      </form>
    </Modal>
  );
}
