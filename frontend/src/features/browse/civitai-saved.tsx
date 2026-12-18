import { BookmarkPlus, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { useDeleteCivitaiPage, useSaveCivitaiPage } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";

type SavedPage = { id: string; name: string; path: string };

/** Saves the listing on screen under a name, to open again from Saved. */
export function SaveSearch(props: { path: () => string | undefined }) {
  const save = useSaveCivitaiPage();
  const [open, setOpen] = createSignal(false);
  const [name, setName] = createSignal("");
  const submit = async () => {
    const id = name()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64);
    if (!id) return;
    await save.mutate({ id, name: name().trim(), path: props.path()! });
    setOpen(false);
    setName("");
  };
  return (
    <Show when={props.path()}>
      <Button variant="ghost" label="Save Search" class="shrink-0" onClick={() => setOpen(true)}>
        <Icon of={BookmarkPlus} />
      </Button>
      <Modal
        open={open()}
        onOpenChange={setOpen}
        title="Save Search"
        size="sm"
        footer={
          <DialogFooter>
            <Button variant="tertiary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={save.isPending || !name().trim()} onClick={() => void submit()}>
              Save
            </Button>
          </DialogFooter>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <TextField label="Name" value={name()} onChange={setName} autofocus />
        </form>
      </Modal>
    </Show>
  );
}

/** The account's saved searches, each opening the listing it names. */
export function SavedPages(props: { pages: SavedPage[]; onOpen: (path: string) => void }) {
  const remove = useDeleteCivitaiPage();
  return (
    <Show when={props.pages.length}>
      <ul class="mb-4 flex flex-wrap gap-2" aria-label="Saved Searches">
        <For each={props.pages}>
          {(p) => (
            <li class="flex items-center rounded-full bg-surface pl-3">
              <button type="button" class="text-sm" onClick={() => props.onOpen(p.path)}>
                {p.name}
              </button>
              <Button
                variant="ghost"
                size="sm"
                label={`Remove ${p.name}`}
                onClick={() => remove.mutate(p.id)}
              >
                <Icon of={X} />
              </Button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

export const NoSaved = () => <Empty>Models you save and searches you keep show here.</Empty>;
