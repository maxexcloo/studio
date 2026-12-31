import { createSignal, Show } from "solid-js";

import type { StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";
import { Button } from "../../ui/buttons/button";
import { Stepper } from "../../ui/fields/stepper";
import { TextArea, TextField } from "../../ui/fields/text-field";
import { DialogFooter } from "../../ui/layers/modal";
import { Sheet } from "../../ui/layers/sheet";
import { ErrorMessage } from "../../ui/marks/error-message";
import { toast } from "../../ui/notices/toast";
import { CastField } from "./form";
import { useDropShot } from "./menu";
import { useSaveShot } from "./queries";

const formOf = (shot?: StoryboardShot) => ({
  prompt: shot?.prompt ?? "",
  camera: shot?.camera ?? "",
  seconds: shot?.seconds ?? 5,
  characters: (shot?.characters ?? []).map((c) => c.id),
});

/** New Shot and Edit Shot; the prompt is text for generation models, so American English. */
export function ShotForm(props: {
  storyboard: StoryboardStoryboard;
  open: boolean;
  /** The shot as it was when picked; a new one has none. */
  shot?: StoryboardShot;
  onClose: () => void;
}) {
  const save = useSaveShot();
  const drop = useDropShot();
  const [form, setForm] = createSignal(() => formOf(props.shot));
  const set = (patch: Partial<ReturnType<typeof formOf>>) => setForm((f) => ({ ...f, ...patch }));
  const shot = () => props.shot;
  /** What the length chosen comes out at, where that is another. */
  const made = () => {
    const { seconds } = form();
    const length =
      shot()?.seconds === seconds ? shot()!.length : props.storyboard.lengths?.[seconds - 1];
    return length && Math.abs(length - seconds) >= 0.1 ? length.toFixed(1) : undefined;
  };
  const submit = () =>
    void save.mutate({ id: props.storyboard.id, shot: shot()?.id, input: form() }).then(
      () => props.onClose(),
      (e: Error) => props.open || toast.error(`The shot wasn't saved. ${e.message}`),
    );
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={shot() ? "Edit Shot" : "New Shot"}
      placement="right"
      footer={
        <DialogFooter
          leading={
            <Show when={shot()}>
              {(s) => (
                <Button
                  variant="tertiary"
                  tone="danger"
                  onClick={() => drop(props.storyboard.id, s().id, props.onClose)}
                >
                  Delete
                </Button>
              )}
            </Show>
          }
        >
          <Button variant="tertiary" onClick={() => props.onClose()}>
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
        <div class="space-y-1">
          <Stepper
            label="Length"
            value={form().seconds}
            min={1}
            max={60}
            format={{ style: "unit", unit: "second" }}
            onChange={(seconds) => set({ seconds: Math.round(seconds) })}
          />
          <Show when={made()}>
            {(s) => (
              <p class="text-sm text-muted">Comes out at {s()} s, as its video model rounds up.</p>
            )}
          </Show>
        </div>
        <CastField value={form().characters} onChange={(characters) => set({ characters })} />
        <Show when={save.error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Show>
      </div>
    </Sheet>
  );
}
