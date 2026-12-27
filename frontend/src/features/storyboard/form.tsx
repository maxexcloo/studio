import { createSignal, Show } from "solid-js";

import type { StoryboardStoryboard } from "../../api/types.gen";
import { noop } from "../../queries/client";
import { useSaveStoryboard } from "../../queries/storyboard";
import { Button } from "../../ui/button";
import { ErrorMessage } from "../../ui/error-message";
import { DialogFooter } from "../../ui/modal";
import { Sheet } from "../../ui/sheet";
import { TextArea, TextField } from "../../ui/text-field";
import { CastField } from "./cast-field";

/** What the form starts from: a storyboard to edit, or what a new one begins with. */
export type StoryboardDraft = {
  id?: number;
  title?: string;
  brief?: string;
  characters?: number[];
};
const blank = { title: "", brief: "", characters: [] as number[] };

/** New Storyboard and Edit Storyboard: its title, the story its shots tell and who it is about. */
export function StoryboardForm(props: {
  /** Opens the form; undefined closes it. */
  from?: StoryboardDraft;
  onClose: () => void;
  onSaved?: (b: StoryboardStoryboard) => void;
}) {
  const save = useSaveStoryboard();
  const [form, setForm] = createSignal(() => ({ ...blank, ...props.from }));
  const set = (patch: Partial<typeof blank>) => setForm((f) => ({ ...f, ...patch }));
  const id = () => props.from?.id;
  const close = () => {
    save.reset();
    props.onClose();
  };
  const submit = () => {
    const { title, brief, characters } = form();
    void save.mutate({ id: id(), input: { title, brief, characters } }).then((b) => {
      close();
      props.onSaved?.(b);
    }, noop);
  };
  // A new one may leave its title to the text model; it needs something to be known by.
  const ready = () => !!form().title.trim() || (!id() && !!form().brief.trim());
  return (
    <Sheet
      open={!!props.from}
      onOpenChange={(open) => !open && close()}
      title={id() ? "Edit Storyboard" : "New Storyboard"}
      placement="right"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button disabled={!ready()} pending={save.isPending} onClick={submit}>
            {id() ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <TextField
          label="Title"
          value={form().title}
          maxLength={200}
          onChange={(title) => set({ title })}
        />
        <TextArea
          label="Brief"
          rows={5}
          value={form().brief}
          maxLength={8000}
          placeholder="The story or idea the shots tell"
          onChange={(brief) => set({ brief })}
        />
        <CastField value={form().characters} onChange={(characters) => set({ characters })} />
        <Show when={save.error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Show>
      </div>
    </Sheet>
  );
}
