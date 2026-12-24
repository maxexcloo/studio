import { Bookmark, BookmarkX, Download, FolderInput, FolderKanban } from "lucide";
import { createSignal, Show } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import { importCivitaiMedia } from "../../queries/civitai";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { byLabel } from "../../ui/menu-items";
import { toast } from "../../ui/toast";
import { useAddToProject } from "../browse/add-to-project";
import { importEach } from "../browse/bulk-import";
import { SelectingBar } from "../browse/frame";
import { mediaToAdd } from "./civitai-actions";
import { collectionItems, type Ref, type Saved } from "./civitai-lists";
import { view } from "./civitai-options";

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
  const toProject = useAddToProject();
  /** Add to Project's rows for the images and videos chosen, none while Dream is off. */
  const projectRows = () => toProject(mediaToAdd(media().map((m) => m.item)))[0]?.items;
  // Those already imported stay as they are, so nothing arrives twice.
  const fresh = () => media().filter((m) => !m.item.mediaId);
  const refs = () => props.entries.map((e) => props.refOf(e));
  const inSaved = () => view.saved;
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
      onDone={done}
    >
      <Show when={fresh().length}>
        <Button variant="ghost" label="Import" pending={busy()} onClick={() => void run()}>
          <Icon of={Download} />
        </Button>
      </Show>
      <Show when={media().length && projectRows()}>
        <Menu
          label="Add to Project"
          placement="top-end"
          items={() =>
            (projectRows() ?? []).map((row) => ({
              ...row,
              onSelect: () => {
                row.onSelect?.();
                done();
              },
            }))
          }
          trigger={(p) => (
            <Button {...p} variant="ghost" label="Add to Project">
              <Icon of={FolderKanban} />
            </Button>
          )}
        />
      </Show>
      <Menu
        label="Save"
        placement="top-end"
        // A choice here finishes the selection, as Reddit's does.
        items={() =>
          collectionItems(props.saved, refs()).map((row) => ({
            ...row,
            toggle: false,
            onSelect: () => {
              row.onSelect?.();
              done();
            },
          }))
        }
        trigger={(p) => (
          <Button {...p} variant="ghost" label="Save">
            <Icon of={Bookmark} />
          </Button>
        )}
      />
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
              <Button variant="ghost" {...p} label="Move">
                <Icon of={FolderInput} />
              </Button>
            )}
          />
        </Show>
        {/* Inside a list, Remove takes them out of that list alone; they stay in Saved. */}
        <Button
          variant="ghost"
          label={list() ? "Remove From Collection" : "Remove"}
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
        </Button>
      </Show>
    </SelectingBar>
  );
}
