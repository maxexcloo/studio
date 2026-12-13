import { Download, RotateCcw, Trash2 } from "lucide";
import { Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { usePurge, useRestore } from "../../queries/media";
import { Button } from "../../ui/button";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { SelectionBar as Bar } from "../../ui/selection-bar";
import { useItemActions } from "./actions";
import { useBulkRun } from "./bulk-run";
import { confirmDelete } from "./dialogs";
import { selectAll } from "./select-all";
import {
  AnimateMenu,
  EditMenu,
  CollectionMenu,
  RecreateMenu,
  UpscaleMenu,
} from "./selection-menus";
import { selection, setSelecting, setSelection } from "./selection-state";
import { downloadAll, ShareSelected } from "./share";
import { type Kind } from "./state";

/**
 * The selection bar: the count, quick selects and only the bulk actions that apply. A finished
 * action keeps just the items it failed on selected.
 */
export function SelectionBar(props: { kind: Kind; items: StoreMedia[]; trash: boolean }) {
  const restore = useRestore(),
    purge = usePurge();
  const actions = useItemActions();
  const ids = () => [...selection(props.kind)];
  const { media, run, remove } = useBulkRun(() => props.kind);
  const picked = () => props.items.filter((m) => selection(props.kind).has(m.id));
  const keep = (failed: number[]) => setSelection(props.kind, failed);
  const each = (fn: (m: StoreMedia) => void) => () => {
    picked().forEach(fn);
    keep([]);
  };
  const settled = (all: Promise<unknown>[], list: number[]) =>
    void Promise.allSettled(all).then((r) =>
      keep(list.filter((_, i) => r[i].status === "rejected")),
    );
  const btn = "shrink-0";

  return (
    <Bar
      count={selection(props.kind).size}
      onExit={() => setSelecting(props.kind, false)}
      select={[
        { label: "All", onSelect: () => void selectAll(props.kind) },
        { label: "None", onSelect: () => setSelection(props.kind, []) },
      ]}
    >
      <Show when={picked().length}>
        <span class="mx-1 h-6 w-px shrink-0 bg-separator" />
      </Show>
      <Show when={picked().length}>
        <Show
          when={props.trash}
          fallback={
            <>
              <Button variant="ghost" size="sm" class={btn} onClick={() => run("star")}>
                <Icon of={LIKE} />
                Like
              </Button>
              <Button variant="ghost" size="sm" class={btn} onClick={() => run("hide")}>
                <Icon of={DISLIKE} />
                Dislike
              </Button>
              <Show when={props.kind === "image"}>
                <EditMenu picked={picked()} actions={actions} keep={keep} />
                <AnimateMenu picked={picked()} actions={actions} keep={keep} />
              </Show>
              <UpscaleMenu each={each} actions={actions} />
              <RecreateMenu each={each} actions={actions} />
              <Button
                variant="ghost"
                size="sm"
                class={btn}
                onClick={() => {
                  downloadAll(picked());
                  keep([]);
                }}
              >
                <Icon of={Download} />
                Download
              </Button>
              <ShareSelected picked={picked()} done={() => keep([])} />
              <CollectionMenu ids={ids()} kind={props.kind} />
              <Button
                variant="ghost"
                size="sm"
                class={[btn, "text-danger"]}
                onClick={() => confirmDelete(media().length, remove)}
              >
                <Icon of={Trash2} />
                Move to Trash
              </Button>
            </>
          }
        >
          <Button
            variant="ghost"
            size="sm"
            class={btn}
            onClick={() =>
              settled(
                media().map((id) => restore.mutate(id)),
                media(),
              )
            }
          >
            <Icon of={RotateCcw} />
            Restore
          </Button>
          <Button
            variant="ghost"
            size="sm"
            class={[btn, "text-danger"]}
            onClick={() => {
              const list = media();
              confirmDelete(
                list.length,
                () =>
                  settled(
                    list.map((id) => purge.mutate(id)),
                    list,
                  ),
                true,
              );
            }}
          >
            <Icon of={Trash2} />
            Delete Permanently
          </Button>
        </Show>
      </Show>
    </Bar>
  );
}
