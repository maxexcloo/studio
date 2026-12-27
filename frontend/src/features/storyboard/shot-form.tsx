import { createSignal, Show } from "solid-js";

import type { StoryboardShot } from "../../api/types.gen";
import { noop } from "../../queries/client";
import { useDeleteShot, useSaveShot } from "../../queries/storyboard";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { ErrorMessage } from "../../ui/error-message";
import { DialogFooter } from "../../ui/modal";
import { Sheet } from "../../ui/sheet";
import { Stepper } from "../../ui/stepper";
import { TextArea, TextField } from "../../ui/text-field";
import { CastField } from "./cast-field";

const formOf = (shot?: StoryboardShot) => ({
  prompt: shot?.prompt ?? "",
  camera: shot?.camera ?? "",
  seconds: shot?.seconds ?? 5,
  characters: (shot?.characters ?? []).map((c) => c.id),
});

/** New Shot and Edit Shot; the prompt is text for generation models, so American English. */
export function ShotForm(props: {
  storyboard: number;
  /** Opens the form on a shot as it was when picked, or on a new one; undefined closes it. */
  editing?: { shot?: StoryboardShot };
  onClose: () => void;
}) {
  const save = useSaveShot();
  const remove = useDeleteShot();
  const [form, setForm] = createSignal(() => formOf(props.editing?.shot));
  const set = (patch: Partial<ReturnType<typeof formOf>>) => setForm((f) => ({ ...f, ...patch }));
  const shot = () => props.editing?.shot;
  const close = () => {
    save.reset();
    props.onClose();
  };
  const submit = () =>
    void save.mutate({ id: props.storyboard, shot: shot()?.id, input: form() }).then(close, noop);
  const drop = (id: number) =>
    confirmAction({
      title: "Delete Shot",
      action: "Delete",
      body: "The shot is deleted for good; the others stay as they are.",
      danger: true,
      run: () => void remove.mutate({ id: props.storyboard, shot: id }).then(close, noop),
    });
  return (
    <Sheet
      open={!!props.editing}
      onOpenChange={(open) => !open && close()}
      title={shot() ? "Edit Shot" : "New Shot"}
      placement="right"
      footer={
        <DialogFooter
          leading={
            <Show when={shot()}>
              {(s) => (
                <Button variant="tertiary" tone="danger" onClick={() => drop(s().id)}>
                  Delete
                </Button>
              )}
            </Show>
          }
        >
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button disabled={!form().prompt.trim()} pending={save.isPending} onClick={submit}>
            {shot() ? "Save" : "Add"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <TextArea
          label="Prompt"
          rows={5}
          value={form().prompt}
          maxLength={4000}
          placeholder="What the shot shows and what happens in it"
          onChange={(prompt) => set({ prompt })}
        />
        <TextField
          label="Camera"
          value={form().camera}
          maxLength={500}
          placeholder="Slow push in, medium close-up"
          onChange={(camera) => set({ camera })}
        />
        <Stepper
          label="Length"
          value={form().seconds}
          min={1}
          max={60}
          format={{ style: "unit", unit: "second" }}
          onChange={(seconds) => set({ seconds: Math.round(seconds) })}
        />
        <CastField value={form().characters} onChange={(characters) => set({ characters })} />
        <Show when={save.error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Show>
      </div>
    </Sheet>
  );
}
