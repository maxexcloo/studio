import { createSignal, For, Show } from "solid-js";
import type { HttpapiAppSetting } from "studio-web/types";

import { useSaveSetting } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Modal } from "../../../ui/modal";
import { type Choice } from "../../../ui/select";
import { TextArea, TextField } from "../../../ui/text-field";

/** Edit for a text or list setting: Save stores the value and Use Default clears a stored one. */
export function EditSetting(props: {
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
  const run = (v: ReturnType<typeof value>) =>
    void save.mutate({ key: s().key, value: v }).then(
      () => props.onClose(),
      () => {},
    );
  return (
    <Modal
      open
      onOpenChange={(open) => !open && props.onClose()}
      title={props.label}
      class="w-[min(28rem,calc(100vw-2rem))]"
    >
      <form
        class="space-y-4 px-6 pb-5"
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
              fallback={<TextField label={props.label} value={text()} onChange={setText} />}
            >
              <TextArea label={props.label} value={text()} onChange={setText} rows={3} />
            </Show>
          }
        >
          {(choices) => (
            <div class="max-h-64 space-y-0.5 overflow-y-auto">
              <For each={choices()} fallback={<p class="text-sm text-muted">Nothing to choose.</p>}>
                {(c) => (
                  <label class="flex min-h-11 items-center gap-3 text-sm md:min-h-9">
                    <input
                      type="checkbox"
                      class="size-4"
                      checked={picked().includes(c.value)}
                      onChange={(e) =>
                        setPicked((p) =>
                          e.currentTarget.checked
                            ? [...p, c.value]
                            : p.filter((v) => v !== c.value),
                        )
                      }
                    />
                    {c.label}
                  </label>
                )}
              </For>
            </div>
          )}
        </Show>
        <p class="text-xs text-muted">
          {s().description}
          {list() && !props.choices ? " One per line." : ""}
        </p>
        <div class="flex items-center justify-end gap-2">
          <Show when={s().source === "app"}>
            <Button
              variant="secondary"
              class="mr-auto"
              disabled={save.isPending}
              onClick={() => run(null)}
            >
              Use Default
            </Button>
          </Show>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
