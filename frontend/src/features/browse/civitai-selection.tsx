import { BookmarkX, Download, FolderInput, ListPlus } from "lucide";
import { createSignal, Show } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { importCivitaiMedia } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { SelectionBar } from "../../ui/selection-bar";
import { toast } from "../../ui/toast";
import { openLists, type Ref, type Saved } from "./civitai-lists";
import { view } from "./civitai-options";

/** The selection bar: imports the images and videos chosen, saves them to lists, or in Saved moves or removes them. */
export function SelectedBar<T extends { key: string } & ({ item: CivitaiItem } | object)>(props: {
  entries: T[];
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
    const failed = new Set<string>();
    let reason = "";
    setBusy(true);
    for (const { key, item } of items)
      await importCivitaiMedia(item.id).catch((e) => {
        failed.add(key);
        reason = e instanceof Error ? e.message : "Couldn't import";
      });
    setBusy(false);
    if (failed.size) {
      toast.error(`${items.length - failed.size} of ${items.length} imported. ${reason}`);
      return props.onSelect(failed);
    }
    toast.success(
      `Imported ${items.length} to ${items.every((i) => i.item.kind === "video") ? "Videos" : items.some((i) => i.item.kind === "video") ? "Images & Videos" : "Images"}`,
    );
    done();
  };
  return (
    <div class="pointer-events-none absolute inset-x-0 bottom-(--dock-bottom) flex justify-center px-(--dock-inset)">
      <div class="pointer-events-auto">
        <SelectionBar
          inline
          count={props.entries.length}
          onExit={done}
          select={
            desktop()
              ? [
                  { label: "All", onSelect: () => props.onAll() },
                  { label: "None", onSelect: () => props.onSelect(new Set()) },
                ]
              : undefined
          }
        >
          <Show when={fresh().length}>
            <Button variant="ghost" size="sm" disabled={busy()} onClick={() => void run()}>
              {busy() ? <Spinner /> : <Icon of={Download} />}
              Import
            </Button>
          </Show>
          <Show when={props.entries.length}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                openLists(refs());
                done();
              }}
            >
              <Icon of={ListPlus} />
              Save to List
            </Button>
          </Show>
          <Show when={inSaved() && list() && others().length && props.entries.length}>
            <Menu
              label="Move"
              placement="top-start"
              items={others().map((l) => ({
                label: l.name,
                onSelect: () => {
                  void props.saved.list(refs(), { add: l.id, from: view.list }).catch(() => {});
                  done();
                },
              }))}
              trigger={(p) => (
                <Button {...p} variant="ghost" size="sm" menu>
                  <Icon of={FolderInput} />
                  Move
                </Button>
              )}
            />
          </Show>
          <Show when={inSaved() && props.entries.length}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void props.saved.remove(refs()).catch(() => {});
                done();
              }}
            >
              <Icon of={BookmarkX} />
              Remove
            </Button>
          </Show>
          <Show when={!inSaved() && props.entries.length}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void props.saved.list(refs(), {}).catch(() => {});
                done();
              }}
            >
              Save
            </Button>
          </Show>
        </SelectionBar>
      </div>
    </div>
  );
}
