import { Bookmark, BookmarkX, Download, FolderInput, ListPlus } from "lucide";
import { createSignal, Show } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import { importCivitaiMedia } from "../../queries/browse";
import { ActionButton } from "../../ui/action-bar";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { byLabel } from "../../ui/menu-items";
import { toast } from "../../ui/toast";
import { importEach } from "./bulk-import";
import { openLists, type Ref, type Saved } from "./civitai-lists";
import { view } from "./civitai-options";
import { SelectingBar } from "./frame";

/** The selection bar: imports the images and videos chosen, saves them to lists, or in Saved moves or removes them. */
export function SelectedBar<T extends { key: string } & ({ item: CivitaiItem } | object)>(props: {
  entries: T[];
  /** How many there are to choose from. */
  total: number;
  saved: Saved;
  refOf: (entry: T) => Ref;
  onAll: () => void;
  onSelect: (keys: Set<string> | undefined) => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const media = () =>
    props.entries.flatMap((e) => ("item" in e ? [{ key: e.key, item: e.item }] : []));
  // Those already imported stay as they are, so nothing arrives twice.
  const fresh = () => media().filter((m) => !m.item.mediaId);
  const refs = () => props.entries.map((e) => props.refOf(e));
  const inSaved = () => view.tab === "saved";
  const list = () => props.saved.lists().find((l) => l.id === view.list);
  const others = () => props.saved.lists().filter((l) => l.id !== view.list);
  const done = () => props.onSelect(undefined);
  const run = async () => {
    const items = fresh();
    setBusy(true);
    const { failed } = await importEach(items, "item", ({ item }) => importCivitaiMedia(item.id));
    setBusy(false);
    if (failed.length) return props.onSelect(new Set(failed.map((m) => m.key)));
    toast.success(
      `Imported ${items.length} to ${items.every((i) => i.item.kind === "video") ? "Videos" : items.some((i) => i.item.kind === "video") ? "Images & Videos" : "Images"}`,
    );
    done();
  };
  return (
    <SelectingBar
      count={props.entries.length}
      total={props.total}
      onAll={() => props.onAll()}
      onNone={() => props.onSelect(new Set())}
      onDone={done}
    >
      <Show when={fresh().length}>
        <ActionButton label="Import" disabled={busy()} onClick={() => void run()}>
          {busy() ? <Spinner /> : <Icon of={Download} />}
        </ActionButton>
      </Show>
      <Show when={!inSaved()}>
        <ActionButton
          label="Save"
          onClick={() => {
            void props.saved.list(refs(), {}).catch(() => {});
            done();
          }}
        >
          <Icon of={Bookmark} />
        </ActionButton>
      </Show>
      <ActionButton
        label="Save to List"
        onClick={() => {
          openLists(refs());
          done();
        }}
      >
        <Icon of={ListPlus} />
      </ActionButton>
      <Show when={inSaved()}>
        <Show when={list() && others().length}>
          <Menu
            label="Move"
            placement="top-start"
            items={byLabel(others()).map((l) => ({
              label: l.name,
              onSelect: () => {
                void props.saved.list(refs(), { add: l.id, from: view.list }).catch(() => {});
                done();
              },
            }))}
            trigger={(p) => (
              <ActionButton {...p} label="Move">
                <Icon of={FolderInput} />
              </ActionButton>
            )}
          />
        </Show>
        {/* Inside a list, Remove takes them out of that list alone; they stay in Saved. */}
        <ActionButton
          label={list() ? "Remove From List" : "Remove"}
          onClick={() => {
            const from = list()?.id,
              taken = refs(),
              relist = props.saved.list;
            if (from === undefined) void props.saved.remove(taken).catch(() => {});
            else {
              void props.saved.list(taken, { from }).catch(() => {});
              undoable(
                `Removed ${count(taken.length, "item")} from ${list()!.name}`,
                () => void relist(taken, { add: from }).catch(() => {}),
              );
            }
            done();
          }}
        >
          <Icon of={BookmarkX} />
        </ActionButton>
      </Show>
    </SelectingBar>
  );
}
