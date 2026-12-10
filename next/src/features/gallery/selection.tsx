import { Portal } from "@solidjs/web";
import { ChevronDown, Download, EyeOff, RotateCcw, Star, Trash2, X } from "lucide";
import { Show } from "solid-js";
import { toast } from "solid-sonner";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { count } from "../../lib/format";
import { useCancel, useRetry } from "../../queries/jobs";
import { useBulk, usePurge, useRestore } from "../../queries/media";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { useItemActions } from "./actions";
import { confirmDelete } from "./dialogs";
import { noop } from "./item-jobs";
import { selectAll } from "./select-all";
import {
  AnimateMenu,
  EditMenu,
  CollectionMenu,
  RecreateMenu,
  UpscaleMenu,
} from "./selection-menus";
import { downloadAll } from "./share";
import { selection, setSelecting, setSelection, type Kind } from "./state";

/**
 * The selection bar: the count, quick selects and only the bulk actions that apply. A finished
 * action keeps just the items it failed on selected. Jobs are selected by negative id.
 */
export function SelectionBar(props: {
  kind: Kind;
  items: StoreMedia[];
  jobs: StoreJob[];
  trash: boolean;
}) {
  const bulk = useBulk(),
    restore = useRestore(),
    purge = usePurge(),
    cancel = useCancel(),
    retry = useRetry();
  const actions = useItemActions();
  const ids = () => [...selection(props.kind)];
  // Media IDs, loaded or not (Select All reaches past the loaded pages); work tiles are negative.
  const media = () => ids().filter((id) => id > 0);
  const picked = () => props.items.filter((m) => selection(props.kind).has(m.id));
  const pickedJobs = () => props.jobs.filter((j) => selection(props.kind).has(-j.id));
  const failedJobs = () => props.jobs.filter((j) => j.status === "failed");
  const keep = (failed: number[]) => setSelection(props.kind, failed);

  const run = (action: "like" | "dislike" | "trash") => {
    const list = media();
    void bulk.mutate({ action, ids: list }).then((results) => {
      const failed = (results ?? []).filter((r) => r.error).map((r) => r.id);
      keep(failed);
      if (action === "dislike")
        toast(`${count(list.length, "Item")} Hidden`, {
          action: {
            label: "Undo",
            onClick: () => void bulk.mutate({ action: "neutral", ids: list }),
          },
        });
      if (action === "trash")
        toast(`Moved ${count(list.length, "Item")} to Trash`, {
          action: {
            label: "Undo",
            onClick: () => void bulk.mutate({ action: "restore", ids: list }),
          },
        });
      if (!failed.length && action !== "like") setSelecting(props.kind, false);
    }, noop);
  };
  const remove = () => run("trash");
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
    <Portal>
      <div
        role="toolbar"
        aria-label="Selection"
        class="fixed bottom-[max(0.5rem,env(safe-area-inset-bottom))] inset-x-2 z-30 flex md:right-auto md:left-1/2 md:w-max md:max-w-[calc(100vw-2rem)] md:-translate-x-1/2 items-center gap-1 overflow-x-auto rounded-xl border border-border bg-overlay p-1.5 shadow-(--overlay-shadow) [scrollbar-width:none] "
        style={{ animation: "rise 250ms var(--ease-spring)" }}
      >
        <Button
          variant="ghost"
          label="Exit Selection"
          class={btn}
          onClick={() => setSelecting(props.kind, false)}
        >
          <Icon of={X} />
        </Button>
        <span class="shrink-0 px-1 text-sm font-medium tabular-nums">
          {selection(props.kind).size} Selected
        </span>
        <Menu
          label="Select"
          placement="top-start"
          items={[
            {
              label: "All",
              onSelect: () =>
                void selectAll(
                  props.kind,
                  props.jobs.map((j) => -j.id),
                ),
            },
            {
              label: "Failed",
              disabled: !failedJobs().length,
              onSelect: () =>
                setSelection(
                  props.kind,
                  failedJobs().map((j) => -j.id),
                ),
            },
            { label: "None", onSelect: () => setSelection(props.kind, []) },
          ]}
          trigger={(p) => (
            <Button {...p} variant="ghost" size="sm" class={btn}>
              Select
              <Icon of={ChevronDown} class="size-4" />
            </Button>
          )}
        />
        <span class="mx-1 h-6 w-px shrink-0 bg-separator" />
        <Show when={pickedJobs().length}>
          <Show when={pickedJobs().some((j) => j.status === "failed")}>
            <Button
              variant="ghost"
              size="sm"
              class={btn}
              onClick={() =>
                settled(
                  pickedJobs()
                    .filter((j) => j.status === "failed")
                    .map((j) => retry.mutate(j.id)),
                  [],
                )
              }
            >
              <Icon of={RotateCcw} />
              Retry
            </Button>
          </Show>
          <Button
            variant="ghost"
            size="sm"
            class={btn}
            onClick={() =>
              settled(
                pickedJobs().map((j) => cancel.mutate(j.id)),
                [],
              )
            }
          >
            <Icon of={X} />
            {pickedJobs().every((j) => j.status === "failed") ? "Clear" : "Stop"}
          </Button>
        </Show>
        <Show when={picked().length}>
          <Show
            when={props.trash}
            fallback={
              <>
                <Button variant="ghost" size="sm" class={btn} onClick={() => run("like")}>
                  <Icon of={Star} />
                  Star
                </Button>
                <Button variant="ghost" size="sm" class={btn} onClick={() => run("dislike")}>
                  <Icon of={EyeOff} />
                  Hide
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
                <CollectionMenu ids={ids()} />
                <Button
                  variant="ghost"
                  size="sm"
                  class={[btn, "text-danger"]}
                  onClick={() => confirmDelete(media().length, remove)}
                >
                  <Icon of={Trash2} />
                  Delete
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
      </div>
    </Portal>
  );
}
