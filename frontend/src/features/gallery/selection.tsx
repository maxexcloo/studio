import { Download, Ellipsis, Trash2 } from "lucide";
import { Show } from "solid-js";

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
import { selection, setSelecting, setSelection } from "./selection-state";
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
  const collectionItems = useCollectionItems(ids, () => props.kind);
  const compareSelected = useCompareSelected();
  const me = useMe();
  const sel = () => ({ picked: picked(), actions, keep });
  const selectItems = (): MenuItem[] => [
    { label: "All", onSelect: () => void selectAll(props.kind) },
    { label: "None", onSelect: () => setSelection(props.kind, []) },
  ];
  // A phone's bar keeps the likes and Delete in reach; everything else is in one ⋯, A–Z.
  const overflow = (): MenuItem[] => [
    { label: "Select", items: selectItems() },
    ...(picked().length
      ? [
          { divider: true, label: "Add to Collection", items: collectionItems() },
          { label: "Animate", items: animateItems(sel()) },
          {
            label: "Download",
            onSelect: () => {
              downloadAll(picked());
              keep([]);
            },
          },
          ...(props.kind === "image"
            ? [{ label: "Edit", items: editItems(sel(), hasPlugin(me, "people")) }]
            : []),
          { label: "Recreate", items: recreateItems(sel(), each, compareSelected(sel())) },
          ...shareItem(picked, keep),
          { label: "Upscale", items: upscaleItems(each, actions) },
        ]
      : []),
  ];

  return (
    <Bar
      count={selection(props.kind).size}
      onExit={() => setSelecting(props.kind, false)}
      select={desktop() ? selectItems() : undefined}
    >
      <Show when={desktop() && picked().length}>
        <span class="mx-1 h-6 w-px shrink-0 bg-separator" />
      </Show>
      <Show when={picked().length}>
        <Button
          variant="ghost"
          size="sm"
          label={desktop() ? undefined : "Like"}
          class={btn}
          onClick={() => run("star")}
        >
          <Icon of={LIKE} />
          <Show when={desktop()}>Like</Show>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          label={desktop() ? undefined : "Dislike"}
          class={btn}
          onClick={() => run("hide")}
        >
          <Icon of={DISLIKE} />
          <Show when={desktop()}>Dislike</Show>
        </Button>
        <Show when={desktop()}>
          <Show when={props.kind === "image"}>
            <EditMenu {...sel()} />
          </Show>
          <AnimateMenu {...sel()} />
          <UpscaleMenu each={each} actions={actions} />
          <RecreateMenu {...sel()} each={each} compare={compareSelected(sel())} />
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
      <Show when={!desktop()}>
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
