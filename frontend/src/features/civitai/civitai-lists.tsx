import { Plus } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import { count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import {
  useCivitaiBookmark,
  useCivitaiBookmarks,
  useSaveCivitaiList,
  type CivitaiBookmarkChange,
} from "../../queries/civitai";
import { ready } from "../../queries/client";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea, TextField } from "../../ui/text-field";

/** Something to save: a model, or an image or video, whose prompt teaches Taste once saved. */
export type Ref = { kind: "model" | "media"; id: number; name: string; prompt?: string };
const edit = ({ kind, id, prompt }: Ref) => ({ kind, id, prompt });

/** What the account saved, and saving, removing and listing more. */
export function useSaved() {
  const bookmarks = useCivitaiBookmarks();
  const change = useCivitaiBookmark();
  const all = () => ready(bookmarks);
  const of = (r: Pick<Ref, "kind" | "id">) =>
    (r.kind === "model" ? all()?.models : all()?.media)?.find((b) => b.id === r.id);
  return {
    query: bookmarks,
    all,
    lists: () => all()?.lists ?? [],
    of,
    change: change.mutate,
    /** Removes items, offering to put them back with the lists and notes they had. */
    remove: (refs: Ref[]) => {
      const had = refs.flatMap((r) => {
        const b = of(r);
        return b
          ? [{ kind: r.kind, id: r.id, note: b.note ?? "", lists: [...(b.lists ?? [])] }]
          : [];
      });
      undoable(
        refs.length === 1 ? "Removed from Saved" : `Removed ${refs.length} from Saved`,
        () => void change.mutate({ items: had }).catch(() => {}),
      );
      return change.mutate({ items: refs.map(edit), remove: true });
    },
    toggle(r: Ref) {
      void (of(r) ? this.remove([r]) : change.mutate({ items: [edit(r)] })).catch(() => {});
    },
    list: (refs: Ref[], options: Pick<CivitaiBookmarkChange, "add" | "from">) =>
      change.mutate({ items: refs.map(edit), ...options }),
  };
}
export type Saved = ReturnType<typeof useSaved>;

/**
 * Save to Collection's rows, as Reddit's: Saved, which bookmarks at once, then each collection, a
 * tick after those holding every item, and a new one.
 */
export const collectionItems = (saved: Saved, refs: Ref[]): MenuItem[] => {
  const row = (label: string, on: boolean, change: () => Promise<unknown>) => ({
    label,
    checked: on,
    toggle: true,
    onSelect: () => void change().catch(() => {}),
  });
  const all = refs.every((r) => saved.of(r));
  return [
    row("Saved", all, () => (all ? saved.remove(refs) : saved.list(refs, {}))),
    ...saved.lists().map((l) => {
      const within = refs.every((r) => saved.of(r)?.lists?.includes(l.id));
      return row(l.name, within, () => saved.list(refs, within ? { from: l.id } : { add: l.id }));
    }),
    {
      label: "New Collection…",
      icon: <Icon of={Plus} />,
      divider: true,
      onSelect: () => openLists(refs),
    },
  ];
};

/** A collection's name on a line with Add, for a new one; the code and API call it a list. */
function NewList(props: { onMade: (id: number) => void }) {
  const save = useSaveCivitaiList();
  const [name, setName] = createSignal("");
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name().trim() || save.isPending) return;
    const made = await save.mutate({ name: name().trim() }).catch(() => undefined);
    if (!made) return;
    setName("");
    props.onMade(made.id);
  };
  return (
    <form onSubmit={(e) => void submit(e)} class="flex items-center gap-2">
      <TextField
        label="New Collection"
        hideLabel
        placeholder="New Collection"
        value={name()}
        onChange={setName}
      />
      <Button type="submit" variant="secondary" label="Add Collection" disabled={!name().trim()}>
        <Icon of={Plus} />
      </Button>
    </form>
  );
}

/** The account's lists to tick for one or more items, a new one, and one item's note. */
export function ListPicker(props: { refs: Ref[] }) {
  const saved = useSaved();
  const within = (list: number) =>
    props.refs.every((r) => saved.of(r)?.lists?.includes(list)) && props.refs.length > 0;
  const set = (list: number, on: boolean) =>
    void saved.list(props.refs, on ? { add: list } : { from: list }).catch(() => {});
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-col">
        <For each={saved.lists()} keyed={(l) => l.id}>
          {(l) => (
            <Checkbox
              label={l().name}
              checked={within(l().id)}
              onChange={(on) => set(l().id, on)}
            />
          )}
        </For>
      </div>
      <NewList onMade={(id) => set(id, true)} />
      <Show when={props.refs.length === 1 && props.refs[0]} keyed>
        {(r) => <Note item={r} saved={saved} />}
      </Show>
    </div>
  );
}

/** The account's own note on a saved item, kept when the field is left. */
function Note(props: { item: Ref; saved: Saved }) {
  const now = () => props.saved.of(props.item)?.note ?? "";
  const [text, setText] = createSignal(untrack(now));
  const keep = () => {
    if (text().trim() === now()) return;
    void props.saved
      .change({ items: [{ ...edit(props.item), note: text().trim() }] })
      .catch(() => {});
  };
  return (
    <div onFocusOut={keep}>
      <TextArea
        hideLabel
        label="Note"
        placeholder="Note"
        value={text()}
        onChange={setText}
        rows={2}
      />
    </div>
  );
}

const [listing, setListing] = createSignal<Ref[]>();
/** Opens Save to Collection for these items. */
export const openLists = (refs: Ref[]) => setListing(refs);

/** Save to Collection: one dialog for every tile, as a list of them would each build their own. */
export function ListsDialog() {
  const saved = useSaved();
  const refs = () => listing() ?? [];
  const done = () => setListing();
  const known = () => refs().some((r) => saved.of(r));
  return (
    <Modal
      open={!!listing()}
      onOpenChange={(open) => !open && done()}
      title="Save to Collection"
      size="sm"
      footer={
        <DialogFooter
          leading={
            <Show when={known()}>
              <Button
                variant="tertiary"
                onClick={() => {
                  void saved.remove(refs().filter((r) => saved.of(r))).catch(() => {});
                  done();
                }}
              >
                Remove
              </Button>
            </Show>
          }
        >
          <Button onClick={done}>Done</Button>
        </DialogFooter>
      }
    >
      <p class="truncate pb-2 text-sm text-muted">
        {refs().length === 1 ? refs()[0]!.name : count(refs().length, "Item")}
      </p>
      <Show when={listing()}>{(r) => <ListPicker refs={r()} />}</Show>
    </Modal>
  );
}
