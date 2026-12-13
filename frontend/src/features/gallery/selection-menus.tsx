import { ChevronDown } from "lucide";

import type { StoreMedia } from "../../api/types.gen";
import { useAddToCollection, useCollections, useRemoveFromCollection } from "../../queries/views";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import type { useItemActions } from "./actions";
import { askText } from "./dialogs";
import { noop } from "./item-jobs";
import { openSavePerson } from "./save-person";
import { setSelection } from "./selection-state";
import { choices, type Kind } from "./state";

type Actions = ReturnType<typeof useItemActions>;
type Each = (fn: (m: StoreMedia) => void) => () => void;

/** A ghost menu button with a chevron, as the selection bar's menus use. */
const trigger = (label: string) => (p: object) => (
  <Button {...p} variant="ghost" size="sm" class="shrink-0">
    {label}
    <Icon of={ChevronDown} />
  </Button>
);

/** Animate with the first item's choices, applied to each selected image. */
export function AnimateMenu(props: {
  picked: StoreMedia[];
  actions: Actions;
  keep: (ids: number[]) => void;
}) {
  const items = () =>
    props.actions.menus
      .animate(props.picked[0])
      .filter((i) => !i.label.includes("Composer") && !/^(Custom|Review Motion)/.test(i.label))
      .map((i) =>
        i.checked === undefined
          ? {
              ...i,
              onSelect: () => {
                props.picked.forEach((m) =>
                  props.actions.menus
                    .animate(m)
                    .find((x) => x.label === i.label)
                    ?.onSelect?.(),
                );
                props.keep([]);
              },
            }
          : i,
      );
  return (
    <Menu label="Animate" placement="top-start" items={items()} trigger={trigger("Animate")} />
  );
}

export function UpscaleMenu(props: { each: Each; actions: Actions }) {
  return (
    <Menu
      label="Upscale"
      placement="top-start"
      items={[
        {
          label: "2×",
          onSelect: props.each((m) => props.actions.upscale(m, { scale: 2 })),
        },
        {
          label: "4×",
          onSelect: props.each((m) => props.actions.upscale(m, { scale: 4 })),
        },
      ]}
      trigger={trigger("Upscale")}
    />
  );
}

export function RecreateMenu(props: { each: Each; actions: Actions }) {
  return (
    <Menu
      label="Recreate"
      placement="top-start"
      items={[
        {
          label: "Run Again",
          onSelect: props.each((m) => m.prompt && props.actions.again(m)),
        },
        {
          label: "Same Seed",
          onSelect: props.each(
            (m) => m.prompt && props.actions.again(m, { seed: m.settings.seed }),
          ),
        },
      ]}
      trigger={trigger("Recreate")}
    />
  );
}

export function CollectionMenu(props: { ids: number[]; kind: Kind }) {
  const addTo = useAddToCollection(),
    removeFrom = useRemoveFromCollection(),
    collections = useCollections();
  const view = () => choices(props.kind).view;
  const items = (): MenuItem[] => [
    ...(collections.isSuccess ? (collections.data ?? []) : []).map((c) => ({
      label: c.name,
      hint: String(c.count),
      onSelect: () => void addTo.mutate({ collection: c.id, ids: props.ids }).catch(noop),
    })),
    {
      divider: true,
      label: "New Collection…",
      onSelect: () =>
        askText({
          title: "New Collection",
          label: "Name",
          action: "Create",
          run: (name) => void addTo.mutate({ name, ids: props.ids }).catch(noop),
        }),
    },
    ...(view().startsWith("collection:")
      ? [
          {
            divider: true,
            label: "Remove from Collection",
            onSelect: () =>
              void removeFrom
                .mutate({ collection: view().slice(11), ids: props.ids })
                .then(() => setSelection(props.kind, []))
                .catch(noop),
          },
        ]
      : []),
  ];
  return (
    <Menu
      label="Add to Collection"
      placement="top-end"
      items={items()}
      trigger={trigger("Add to Collection")}
    />
  );
}

/** Edit with the first item's changes, applied to each selected image. */
export function EditMenu(props: {
  picked: StoreMedia[];
  actions: Actions;
  keep: (ids: number[]) => void;
}) {
  const items = () =>
    props.actions.menus
      .edit(props.picked[0])
      .filter(
        (i) =>
          !i.label.includes("Composer") &&
          i.label !== "Ask for a Change…" &&
          i.label !== "Save Person…",
      )
      .map((i) =>
        i.checked === undefined && !i.section?.includes("Model")
          ? {
              ...i,
              onSelect: () => {
                props.picked.forEach((m) =>
                  props.actions.menus
                    .edit(m)
                    .find((x) => x.label === i.label)
                    ?.onSelect?.(),
                );
                props.keep([]);
              },
            }
          : i,
      );
  const people = () => props.picked.filter((m) => m.kind === "image").map((m) => m.id);
  return (
    <Menu
      label="Edit"
      placement="top-start"
      items={[
        ...items(),
        {
          divider: true,
          label: "Save Person…",
          disabled: !people().length || people().length > 12,
          onSelect: () => openSavePerson(people()),
        },
      ]}
      trigger={trigger("Edit")}
    />
  );
}
