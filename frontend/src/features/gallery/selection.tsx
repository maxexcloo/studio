import {
  Clapperboard,
  Columns2,
  Download,
  Ellipsis,
  FolderPlus,
  type IconNode,
  Maximize2,
  Pencil,
  RefreshCw,
  Square,
  SquareCheckBig,
  Trash2,
  X,
} from "lucide";
import { For, onCleanup, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { useItems } from "../../queries/media";
import { ActionButton, NamedAction } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { buttonLabel, Menu, type MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { SelectionBar as Bar } from "../../ui/selection-bar";
import { useItemActions } from "./actions";
import { useBulkRun } from "./bulk-run";
import { confirmDelete } from "./dialogs";
import { selectAll } from "./select-all";
import {
  animateItems,
  editItems,
  recreateItems,
  upscaleItems,
  useCollectionItems,
  useCompareSelected,
  useReferenceSelected,
} from "./selection-menus";
import { chosen, selection, setSelecting, setSelection, setSelectionMenu } from "./selection-state";
import { downloadAll, shareItem } from "./share";
import { type Kind } from "./state";

const icon = (of: IconNode) => <Icon of={of} />;

/**
 * The selection bar: the count, quick selects and only the bulk actions that apply. A finished
 * action keeps just the items it failed on selected.
 */
export function SelectionBar(props: { kind: Kind; items: StoreMedia[] }) {
  const actions = useItemActions();
  const { media, run, remove, busy } = useBulkRun(() => props.kind);
  // What runs on each item, rather than on Studio, needs them all loaded. Select All may reach
  // past the loaded pages: up to a hundred items beyond them are read here, and more hide those actions.
  const beyond = () => {
    const have = new Set(props.items.map((m) => m.id));
    const ids = [...selection(props.kind)].filter((id) => !have.has(id));
    return ids.length <= 100 ? ids : [];
  };
  const read = useItems(beyond);
  const picked = () =>
    [...props.items, ...(read.isSuccess ? (read.data ?? []) : [])].filter((m) =>
      selection(props.kind).has(m.id),
    );
  const loaded = () => picked().length === selection(props.kind).size;
  const keep = (failed: number[]) => setSelection(props.kind, failed);
  const each = (fn: (m: StoreMedia) => void) => () => {
    picked().forEach(fn);
    keep([]);
  };
  // A verdict every selected item already has shows pressed, and another tap takes it back.
  const all = (verdict: string) =>
    picked().length > 0 && picked().every((m) => m.verdict === verdict);
  const collectionItems = useCollectionItems();
  const compareSelected = useCompareSelected();
  const referenceSelected = useReferenceSelected();
  const sel = () => ({ picked: picked(), actions, keep });
  const like = () => (all("star") ? "Undo Like" : "Like"),
    dislike = () => (all("hide") ? "Undo Dislike" : "Dislike");
  const rate = (verdict: "star" | "hide") => () => run(all(verdict) ? "neutral" : verdict);
  // The bulk actions in the shared item-action order, each group its own section; the bar and
  // both menus show them from here.
  const groups = (): Record<"create" | "rate" | "share" | "record" | "delete", MenuItem[]> => ({
    create: !loaded()
      ? []
      : props.kind === "audio"
        ? // Uploaded clips have no text to run again.
          picked().some((m) => m.prompt)
          ? [{ label: "Recreate", icon: icon(RefreshCw), items: recreateItems(sel(), each) }]
          : []
        : [
            { label: "Animate", icon: icon(Clapperboard), items: animateItems(sel()) },
            ...(compareSelected(sel())
              ? [{ ...compareSelected(sel())!, icon: icon(Columns2) }]
              : []),
            ...(props.kind === "image"
              ? [{ label: "Edit", icon: icon(Pencil), items: editItems(sel(), referenceSelected) }]
              : []),
            { label: "Recreate", icon: icon(RefreshCw), items: recreateItems(sel(), each) },
            { label: "Upscale", icon: icon(Maximize2), items: upscaleItems(each, actions) },
          ],
    rate: [
      { label: like(), icon: icon(LIKE), onSelect: rate("star") },
      { label: dislike(), icon: icon(DISLIKE), onSelect: rate("hide") },
    ],
    share: [
      {
        label: "Download",
        icon: icon(Download),
        onSelect: () => {
          downloadAll(picked(), chosen(props.kind));
          keep([]);
        },
      },
      ...(loaded() ? shareItem(picked, keep) : []),
    ],
    record: [
      {
        label: "Add to Collection",
        icon: icon(FolderPlus),
        items: collectionItems(chosen(props.kind), props.kind),
      },
    ],
    delete: [
      {
        label: "Delete",
        icon: icon(Trash2),
        danger: true,
        onSelect: () => confirmDelete(media().length, remove),
      },
    ],
  });
  const sections = (keys: (keyof ReturnType<typeof groups>)[]) => {
    const g = groups();
    return selection(props.kind).size ? keys.flatMap((k) => group(g[k])) : [];
  };
  const selectNone = { label: "Select None", icon: icon(Square), onSelect: () => keep([]) };
  // A phone's bar keeps the likes in reach; everything else is in one ⋯, Delete last.
  const overflow = (): MenuItem[] => [
    selectNone,
    ...sections(["create", "record", "share", "delete"]),
  ];
  // Right-click while selecting offers everything the bar does.
  setSelectionMenu(() => () => [
    { label: "Exit Selection", icon: icon(X), onSelect: () => setSelecting(props.kind, false) },
    { label: "Select All", icon: icon(SquareCheckBig), onSelect: () => void selectAll(props.kind) },
    selectNone,
    ...sections(["create", "rate", "record", "share", "delete"]),
  ]);
  onCleanup(() => setSelectionMenu(undefined));

  return (
    // All and None follow the count, and the actions keep to the right.
    <Bar
      count={selection(props.kind).size}
      busy={busy()}
      onExit={() => setSelecting(props.kind, false)}
    >
      <span class="mx-1 h-6 w-px shrink-0 bg-separator" />
      {/* As tall as the bar's actions, so All and None line up with them. */}
      <Button
        variant="ghost"
        class="h-12! shrink-0 @max-xs:h-11!"
        onClick={() => void selectAll(props.kind)}
      >
        All
      </Button>
      <Show when={desktop()}>
        <Button
          variant="ghost"
          class="h-12! shrink-0"
          disabled={!selection(props.kind).size}
          onClick={() => keep([])}
        >
          None
        </Button>
      </Show>
      <span class="ml-auto" />
      <Show when={selection(props.kind).size}>
        <Show when={desktop()}>
          <For each={groups().create} keyed={(i) => i.label}>
            {(i) => <BarAction item={i()} named />}
          </For>
        </Show>
        <ActionButton label={like()} on={all("star")} onClick={rate("star")}>
          <Icon of={LIKE} />
        </ActionButton>
        <ActionButton label={dislike()} on={all("hide")} onClick={rate("hide")}>
          <Icon of={DISLIKE} />
        </ActionButton>
        <Show
          when={desktop()}
          fallback={
            <Menu
              label="More Actions"
              placement="top-end"
              items={overflow()}
              trigger={(p) => (
                <ActionButton {...p} label="More Actions">
                  <Icon of={Ellipsis} />
                </ActionButton>
              )}
            />
          }
        >
          <For
            each={[...groups().record, ...groups().share, ...groups().delete]}
            keyed={(i) => i.label}
          >
            {(i) => <BarAction item={i()} />}
          </For>
        </Show>
      </Show>
    </Bar>
  );
}

/**
 * A selection row as a bar button: named where there is room for the create actions, else its icon,
 * opening its submenu as a menu.
 */
function BarAction(props: { item: MenuItem; named?: boolean }) {
  const button = (p: object) =>
    props.named ? (
      <NamedAction
        {...p}
        label={props.item.label}
        icon={props.item.icon}
        menu={!!props.item.items}
      />
    ) : (
      <ActionButton
        {...p}
        label={props.item.label}
        class={props.item.danger ? "text-danger" : undefined}
      >
        {props.item.icon}
      </ActionButton>
    );
  return (
    <Show
      when={props.item.items}
      fallback={button({
        get disabled() {
          return props.item.disabled;
        },
        onClick: () => props.item.onSelect?.(),
      })}
    >
      {(items) => (
        <Menu
          label={props.item.label}
          placement={props.named ? "top-start" : "top-end"}
          items={items()}
          trigger={button}
          lone={(item) => (
            <BarAction item={{ ...item, label: buttonLabel(item.label) }} named={props.named} />
          )}
        />
      )}
    </Show>
  );
}
