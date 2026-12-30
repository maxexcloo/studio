import { Plus } from "lucide";
import { createSignal, For, untrack } from "solid-js";

import type { CivitaiSavedMediaInput } from "../../api/types.gen";
import { ready } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { askText, taken } from "../../ui/dialogs/dialogs";
import { Checkbox } from "../../ui/fields/checkbox";
import { TextArea, TextField } from "../../ui/fields/text-field";
import { Icon } from "../../ui/marks/icon";
import { byLabel } from "../../ui/menus/menu-items";
import { undoable } from "../../ui/notices/undo";
import { collectionRows, removedFrom } from "../browse/offer";
import {
  useCivitaiBookmark,
  useCivitaiBookmarks,
  useSaveCivitaiList,
  type CivitaiBookmarkChange,
} from "./queries";

/**
 * Something to like: a model, or an image or video, whose prompt teaches Taste once liked and which
 * Studio keeps as shown.
 */
export type Ref = {
  kind: "model" | "media";
  id: number;
  name: string;
  prompt?: string;
  media?: CivitaiSavedMediaInput;
};
const edit = ({ kind, id, prompt, media }: Ref) => ({ kind, id, prompt, media });

/** What the account likes, and liking, unliking and collecting more. */
export function useSaved() {
  const bookmarks = useCivitaiBookmarks();
  const change = useCivitaiBookmark();
  const saveList = useSaveCivitaiList();
  const all = () => ready(bookmarks);
  const of = (r: Pick<Ref, "kind" | "id">) =>
    (r.kind === "model" ? all()?.models : all()?.media)?.find((b) => b.id === r.id);
  const lists = () => byLabel(all()?.lists ?? []);
  const liked = (refs: Ref[]) => refs.every((r) => of(r));
  const list = (refs: Ref[], options: Pick<CivitaiBookmarkChange, "add" | "from">) =>
    void change.mutate({ items: refs.map(edit), ...options }).catch(() => {});
  /** Likes items, or once all are liked takes them out, offering to put them back with the lists and notes they had. */
  const toggle = (refs: Ref[]) => {
    if (!liked(refs)) return list(refs, {});
    const had = refs.map((r) => {
      const b = of(r)!;
      return { ...edit(r), note: b.note ?? "", lists: [...(b.lists ?? [])] };
    });
    void change.mutate({ items: refs.map(edit), remove: true }).catch(() => {});
    undoable(
      removedFrom("Liked", refs.length),
      () => void change.mutate({ items: had }).catch(() => {}),
    );
  };
  return {
    query: bookmarks,
    all,
    lists,
    of,
    change: change.mutate,
    toggle,
    list,
    liked,
    /** Add to Collection's rows for one item or several. */
    rows: (refs: Ref[]) =>
      collectionRows({
        collections: lists().map((l) => {
          const on = refs.every((r) => of(r)?.lists?.includes(l.id));
          return {
            name: l.name,
            on,
            toggle: () => {
              if (!on) return list(refs, { add: l.id });
              list(refs, { from: l.id });
              undoable(removedFrom(l.name, refs.length), () => list(refs, { add: l.id }));
            },
          };
        }),
        create: () =>
          askText({
            title: "New Collection",
            label: "Name",
            action: "Create",
            refuse: taken(lists()),
            run: (name) =>
              void saveList.mutate({ name }).then(
                (l) => list(refs, { add: l.id }),
                () => {},
              ),
          }),
      }),
  };
}
export type Saved = ReturnType<typeof useSaved>;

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
      <Button
        type="submit"
        variant="secondary"
        label="Add Collection"
        disabled={!name().trim() || save.isPending}
        pending={save.isPending}
      >
        <Icon of={Plus} />
      </Button>
    </form>
  );
}

/** The account's collections to tick for an item, a new one, and the item's note. */
export function ListPicker(props: { item: Ref }) {
  const saved = useSaved();
  const set = (list: number, on: boolean) =>
    saved.list([props.item], on ? { add: list } : { from: list });
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-col">
        <For each={saved.lists()} keyed={(l) => l.id}>
          {(l) => (
            <Checkbox
              label={l().name}
              checked={!!saved.of(props.item)?.lists?.includes(l().id)}
              onChange={(on) => set(l().id, on)}
            />
          )}
        </For>
      </div>
      <NewList onMade={(id) => set(id, true)} />
      <Note item={props.item} saved={saved} />
    </div>
  );
}

/** The account's own note on a liked item, kept when the field is left. */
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
