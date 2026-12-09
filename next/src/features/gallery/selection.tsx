import { Portal } from "@solidjs/web";
import { ChevronDown, Download, EyeOff, RotateCcw, Star, Trash2, X } from "lucide";
import { Show } from "solid-js";
import { toast } from "solid-sonner";
import type { StoreJob } from "studio-web/types";

import type { Media } from "../../api/media";
import { count } from "../../lib/format";
import { useCancel, useRetry } from "../../queries/jobs";
import {
  useAddToCollection,
  useBulk,
  useCollections,
  usePurge,
  useRestore,
} from "../../queries/media";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { noop, useItemActions } from "./actions";
import { askText, confirmDelete } from "./dialogs";
import { selection, setSelecting, setSelection, type Kind } from "./state";

const ready = <T,>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/**
 * The selection bar: the count, quick selects and only the bulk actions that apply. A finished
 * action keeps just the items it failed on selected. Jobs are selected by negative id.
 */
export function SelectionBar(props: {
  kind: Kind;
  items: Media[];
  jobs: StoreJob[];
  trash: boolean;
}) {
  const bulk = useBulk(),
    restore = useRestore(),
    purge = usePurge(),
    cancel = useCancel(),
    retry = useRetry();
  const addTo = useAddToCollection(),
    collections = useCollections();
  const actions = useItemActions();
  const ids = () => [...selection(props.kind)];
  const picked = () => props.items.filter((m) => selection(props.kind).has(m.id));
  const pickedJobs = () => props.jobs.filter((j) => selection(props.kind).has(-j.id));
  const failedJobs = () => props.jobs.filter((j) => j.status === "failed");
  const keep = (failed: number[]) => setSelection(props.kind, failed);

  const run = (action: "like" | "dislike" | "delete") => {
    const list = picked().map((m) => m.id);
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
      if (action === "delete")
        toast(`Moved ${count(list.length, "Item")} to Trash`, {
          action: {
            label: "Undo",
            onClick: () => void bulk.mutate({ action: "restore", ids: list }),
          },
        });
      if (!failed.length && action !== "like") setSelecting(props.kind, false);
    }, noop);
  };
  const remove = () => run("delete");
  const each = (fn: (m: Media) => void) => () => {
    picked().forEach(fn);
    keep([]);
  };
  const settled = (all: Promise<unknown>[], list: number[]) =>
    void Promise.allSettled(all).then((r) =>
      keep(list.filter((_, i) => r[i].status === "rejected")),
    );
  const collectionItems = (): MenuItem[] => [
    ...(ready(collections) ?? []).map((c) => ({
      label: c.name,
      hint: String(c.count),
      onSelect: () =>
        void addTo
          .mutate({ collection: c.id, ids: ids() })
          .then(() => toast(`Added to ${c.name}`), noop),
    })),
    {
      divider: true,
      label: "New Collection…",
      onSelect: () =>
        askText({
          title: "New Collection",
          label: "Name",
          action: "Create",
          run: (name) =>
            void addTo.mutate({ name, ids: ids() }).then(() => toast(`Added to ${name}`), noop),
        }),
    },
  ];
  const first = () => picked()[0];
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
                setSelection(props.kind, [
                  ...props.items.map((m) => m.id),
                  ...props.jobs.map((j) => -j.id),
                ]),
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
                  <Menu
                    label="Animate"
                    placement="top-start"
                    items={actions.menus
                      .animate(first())
                      .filter((i) => !i.label.includes("Composer") && i.label !== "Custom…")
                      .map((i) =>
                        i.checked === undefined
                          ? {
                              ...i,
                              onSelect: () => {
                                const one = i.label;
                                picked().forEach((m) =>
                                  actions.menus
                                    .animate(m)
                                    .find((x) => x.label === one)
                                    ?.onSelect?.(),
                                );
                                keep([]);
                              },
                            }
                          : i,
                      )}
                    trigger={(p) => (
                      <Button {...p} variant="ghost" size="sm" class={btn}>
                        Animate
                        <Icon of={ChevronDown} class="size-4" />
                      </Button>
                    )}
                  />
                </Show>
                <Menu
                  label="Upscale"
                  placement="top-start"
                  items={[
                    { label: "2×", onSelect: each((m) => actions.upscale(m, 2)) },
                    { label: "4×", onSelect: each((m) => actions.upscale(m, 4)) },
                  ]}
                  trigger={(p) => (
                    <Button {...p} variant="ghost" size="sm" class={btn}>
                      Upscale
                      <Icon of={ChevronDown} class="size-4" />
                    </Button>
                  )}
                />
                <Menu
                  label="Recreate"
                  placement="top-start"
                  items={[
                    { label: "Run Again", onSelect: each((m) => m.prompt && actions.again(m)) },
                    {
                      label: "Same Seed",
                      onSelect: each(
                        (m) =>
                          m.prompt &&
                          actions.again(m, { seed: (m.params as { seed?: number }).seed }),
                      ),
                    },
                  ]}
                  trigger={(p) => (
                    <Button {...p} variant="ghost" size="sm" class={btn}>
                      Recreate
                      <Icon of={ChevronDown} class="size-4" />
                    </Button>
                  )}
                />
                <Button variant="ghost" size="sm" class={btn} onClick={each(actions.download)}>
                  <Icon of={Download} />
                  Download
                </Button>
                <Menu
                  label="Add to Collection"
                  placement="top-end"
                  items={collectionItems()}
                  trigger={(p) => (
                    <Button {...p} variant="ghost" size="sm" class={btn}>
                      Add to Collection
                      <Icon of={ChevronDown} class="size-4" />
                    </Button>
                  )}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  class={[btn, "text-danger"]}
                  onClick={() => confirmDelete(picked().length, remove)}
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
                  picked().map((m) => restore.mutate(m.id)),
                  picked().map((m) => m.id),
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
                const list = picked().map((m) => m.id);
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
