import { Download, Ellipsis, Trash2 } from "lucide";
import { onCleanup, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { SelectionBar as Bar } from "../../ui/selection-bar";
import { useItemActions } from "./actions";
import { useBulkRun } from "./bulk-run";
import { confirmDelete } from "./dialogs";
import { group } from "./menu-parts";
import { selectAll } from "./select-all";
import {
  animateItems,
  AnimateMenu,
  CollectionMenu,
  editItems,
  EditMenu,
  recreateItems,
  RecreateMenu,
  upscaleItems,
  UpscaleMenu,
  useCollectionItems,
  useCompareSelected,
} from "./selection-menus";
import { selection, setSelecting, setSelection, setSelectionMenu } from "./selection-state";
import { downloadAll, shareItem, ShareSelected } from "./share";
import { type Kind } from "./state";

/**
 * The selection bar: the count, quick selects and only the bulk actions that apply. A finished
 * action keeps just the items it failed on selected.
 */
export function SelectionBar(props: { kind: Kind; items: StoreMedia[] }) {
  const actions = useItemActions();
  const ids = () => [...selection(props.kind)];
  const { media, run, remove } = useBulkRun(() => props.kind);
  const picked = () => props.items.filter((m) => selection(props.kind).has(m.id));
  const keep = (failed: number[]) => setSelection(props.kind, failed);
  const each = (fn: (m: StoreMedia) => void) => () => {
    picked().forEach(fn);
    keep([]);
  };
  const btn = "shrink-0";
  // A verdict every selected item already has shows pressed, and another tap takes it back.
  const all = (verdict: string) =>
    picked().length > 0 && picked().every((m) => m.verdict === verdict);
  const collectionItems = useCollectionItems(ids, () => props.kind);
  const compareSelected = useCompareSelected();
  const me = useMe();
  const sel = () => ({ picked: picked(), actions, keep });
  const like = () => (all("star") ? "Undo Like" : "Like"),
    dislike = () => (all("hide") ? "Undo Dislike" : "Dislike");
  // The bulk actions in the shared item-action order, each group its own section.
  const groups = (): Record<"create" | "rate" | "share" | "record" | "delete", MenuItem[]> => ({
    create: [
      { label: "Animate", items: animateItems(sel()) },
      ...(props.kind === "image"
        ? [{ label: "Edit", items: editItems(sel(), hasPlugin(me, "people")) }]
        : []),
      { label: "Recreate", items: recreateItems(sel(), each, compareSelected(sel())) },
      { label: "Upscale", items: upscaleItems(each, actions) },
    ],
    rate: [
      { label: like(), onSelect: () => run(all("star") ? "neutral" : "star") },
      { label: dislike(), onSelect: () => run(all("hide") ? "neutral" : "hide") },
    ],
    share: [
      {
        label: "Download",
        onSelect: () => {
          downloadAll(picked());
          keep([]);
        },
      },
      ...shareItem(picked, keep),
    ],
    record: [{ label: "Add to Collection", items: collectionItems() }],
    delete: [
      { label: "Delete", danger: true, onSelect: () => confirmDelete(media().length, remove) },
    ],
  });
  const sections = (keys: (keyof ReturnType<typeof groups>)[]) => {
    const g = groups();
    return picked().length ? keys.flatMap((k) => group(g[k])) : [];
  };
  // A phone's bar keeps the likes and Delete in reach; everything else is in one ⋯.
  const overflow = (): MenuItem[] => [
    { label: "Select None", onSelect: () => setSelection(props.kind, []) },
    ...sections(["create", "share", "record"]),
  ];
  // Right-click while selecting offers everything the bar does.
  setSelectionMenu(() => () => [
    { label: "Exit Selection", onSelect: () => setSelecting(props.kind, false) },
    { label: "Select All", onSelect: () => void selectAll(props.kind) },
    { label: "Select None", onSelect: () => setSelection(props.kind, []) },
    ...sections(["create", "rate", "share", "record", "delete"]),
  ]);
  onCleanup(() => setSelectionMenu(undefined));

  return (
    // The toolbar's Select toggles selecting, so the bar has no Exit; All and None follow the count,
    // and the actions keep to the right.
    <Bar count={selection(props.kind).size}>
      <span class="mx-1 h-6 w-px shrink-0 bg-separator" />
      <Button variant="ghost" size="sm" class={btn} onClick={() => void selectAll(props.kind)}>
        All
      </Button>
      <Show when={desktop()}>
        <Button
          variant="ghost"
          size="sm"
          class={btn}
          disabled={!selection(props.kind).size}
          onClick={() => setSelection(props.kind, [])}
        >
          None
        </Button>
      </Show>
      <span class="ml-auto" />
      <Show when={picked().length}>
        <Show when={desktop()}>
          <AnimateMenu {...sel()} />
          <Show when={props.kind === "image"}>
            <EditMenu {...sel()} />
          </Show>
          <RecreateMenu {...sel()} each={each} compare={compareSelected(sel())} />
          <UpscaleMenu each={each} actions={actions} />
        </Show>
        <Button
          variant={all("star") ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={all("star") ? "true" : "false"}
          label={desktop() ? undefined : like()}
          class={btn}
          onClick={() => run(all("star") ? "neutral" : "star")}
        >
          <Icon of={LIKE} />
          <Show when={desktop()}>{like()}</Show>
        </Button>
        <Button
          variant={all("hide") ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={all("hide") ? "true" : "false"}
          label={desktop() ? undefined : dislike()}
          class={btn}
          onClick={() => run(all("hide") ? "neutral" : "hide")}
        >
          <Icon of={DISLIKE} />
          <Show when={desktop()}>{dislike()}</Show>
        </Button>
        <Show when={desktop()}>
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
        </Show>
        <Button
          variant="ghost"
          size="sm"
          label={desktop() ? undefined : "Delete"}
          class={[btn, "text-danger"]}
          onClick={() => confirmDelete(media().length, remove)}
        >
          <Icon of={Trash2} />
          <Show when={desktop()}>Delete</Show>
        </Button>
      </Show>
      <Show when={!desktop() && picked().length}>
        <Menu
          label="More Actions"
          placement="top-end"
          items={overflow()}
          trigger={(p) => (
            <Button {...p} variant="ghost" label="More Actions" class={btn}>
              <Icon of={Ellipsis} />
            </Button>
          )}
        />
      </Show>
    </Bar>
  );
}
