import { createSignal, For, onSettled, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { usePeopleDescribe, usePeopleIdeas } from "../../queries/library";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea, TextField } from "../../ui/text-field";
import { noop } from "./item-jobs";
import { useSavePerson } from "./item-saves";

const [open, setOpen] = createSignal<number[]>();
/** Saves images as a person, with the assistant's name ideas and description where it is on. */
export const openSavePerson = (ids: number[]) => setOpen(ids);

export const SavePerson = () => (
  <Show when={open()}>{(ids) => <Dialog ids={ids()} onClose={() => setOpen()} />}</Show>
);

function Dialog(props: { ids: number[]; onClose: () => void }) {
  const me = useMe();
  const assistant = () => hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant;
  const ideas = usePeopleIdeas(),
    describe = usePeopleDescribe();
  const savePerson = useSavePerson();
  const [name, setName] = createSignal(""),
    [description, setDescription] = createSignal("");
  const [tried, setTried] = createSignal<string[]>([]);
  const suggest = () =>
    void ideas.mutate({ assetIds: props.ids.slice(0, 4), avoid: tried() }).then((r) => {
      setTried((t) => [...t, ...(r.options ?? [])]);
      if (!name()) setName(r.options?.[0] ?? "");
    }, noop);
  onSettled(() => {
    if (!assistant()) return;
    suggest();
    void describe.mutate(props.ids[0]).then((r) => {
      if (!description()) setDescription(r.description.trim());
    }, noop);
  });
  const submit = (e: Event) => {
    e.preventDefault();
    if (!name().trim()) return;
    savePerson(props.ids, name().trim(), description().trim());
    props.onClose();
  };
  return (
    <Modal open onOpenChange={(o) => !o && props.onClose()} title="Save Person" size="lg">
      <form onSubmit={submit} class="space-y-4 px-6 pb-5">
        <div class="flex gap-1.5 overflow-x-auto">
          <For each={props.ids}>
            {(id) => (
              <img src={thumbUrl({ id })} alt="" class="size-14 shrink-0 rounded-sm object-cover" />
            )}
          </For>
        </div>
        <TextField
          label="Name"
          value={name()}
          onChange={setName}
          placeholder="Maya"
          class="[&_input]:text-base md:[&_input]:text-sm"
        />
        <Show when={assistant()}>
          <div class="flex flex-wrap items-center gap-2">
            <For each={ideas.data?.options}>
              {(n) => (
                <button
                  type="button"
                  class="chip chip--md chip--default min-h-11 md:min-h-8"
                  onClick={() => setName(n)}
                >
                  {n}
                </button>
              )}
            </For>
            <Button size="sm" variant="ghost" disabled={ideas.isPending} onClick={suggest}>
              {ideas.isPending ? "Thinking…" : "More Names"}
            </Button>
          </div>
        </Show>
        <TextArea
          label="Description"
          value={description()}
          onChange={setDescription}
          placeholder="Their face and look, as the assistant describes it"
          rows={3}
          class="text-base md:text-sm"
        />
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name().trim()}>
            Save
          </Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}
