import { createSignal, createUniqueId, Show } from "solid-js";

import type { PluginAppSetting } from "../../../api/types.gen";
import { useSaveSetting } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { TextArea, TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";

/** Edit for a text or list setting: Save stores the value and Use Default clears a stored one. */
export function EditSetting(props: {
  open: boolean;
  setting: PluginAppSetting;
  label: string;
  onClose: () => void;
}) {
  const save = useSaveSetting();
  const s = () => props.setting;
  const list = () => s().kind === "list";
  const stored = () => (Array.isArray(s().value) ? (s().value as string[]) : []);
  const [text, setText] = createSignal(
    Array.isArray(s().value) ? stored().join("\n") : String(s().value ?? ""),
  );
  const value = () =>
    list()
      ? text()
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
                  Enter the environment variable name holding the secret. Secret values are never
                  written to disk.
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
