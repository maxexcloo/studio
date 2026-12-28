import { useNavigate } from "@solidjs/router";
import { BookmarkX, FolderPlus, ListVideo, Plus } from "lucide";
import { createSignal } from "solid-js";

import type {
  HttpapiCollectionMediaFormInput,
  StoreCollection,
  StoreMedia,
} from "../../api/types.gen";
import { byName } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { noop } from "../../queries/client";
import { useCompareMedia } from "../../queries/compare";
import { hasPlugin, useMe } from "../../queries/settings";
import {
  markHolding,
  useAddToCollection,
  useCollections,
  useCollectionsHolding,
  useRemoveFromCollection,
} from "../../queries/views";
import { askText, chooseModels, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { addItemReference, referenceFailed } from "../composer/draft";
import { ABOUT } from "./about";
import type { useItemActions } from "./actions";
import { JOIN_MOST, openJoin } from "./dialogs";
import { keptSeed } from "./recreate-menu";
import { selection, setSelection } from "./selection-state";
import { choices, type Kind } from "./state";

type Actions = ReturnType<typeof useItemActions>;
type Each = (fn: (m: StoreMedia) => void) => () => void;
/** The most images one comparison holds, as the Compare plugin allows. */

type Applied = { picked: StoreMedia[]; actions: Actions; keep: (ids: number[]) => void };

/** The item's entry at a menu path, unless it or a parent is unavailable. */
const at = (items: MenuItem[] | undefined, path: string[]): MenuItem | undefined => {
  const [label, ...rest] = path;
  const i = items?.find((x) => x.label === label);
  return !i || i.disabled ? undefined : rest.length ? at(i.items, rest) : i;
};

/** The first item's choices, submenus included, each applied to every selected item. */
const applied = (
  sel: Applied,
  menu: (m: StoreMedia) => MenuItem[],
  keepAsIs: (i: MenuItem) => boolean,
) => {
  const apply = (i: MenuItem, path: string[]): MenuItem => {
    if (keepAsIs(i)) return i;
    const run = () => {
      sel.picked.forEach((m) => at(menu(m), path)?.onSelect?.());
      sel.keep([]);
    };
    if (i.items)
      return {
        ...i,
        disabled: false,
        ...(i.split && i.onSelect && { onSelect: run }),
        items: i.items.map((x) => apply(x, [...path, x.label])),
      };
    return { ...i, onSelect: run };
  };
  return menu(sel.picked[0]).map((i) => apply(i, [i.label]));
};

/**
 * The first item's rows with a bare `Automatic` where the others' Automatic comes to another model,
 * as it names one only while every selected item would run on it.
 */
const agreed = (rows: MenuItem[], others: MenuItem[][]): MenuItem[] =>
  rows.map((row, k) => {
    const theirs = others.map((o) => o[k]);
    const next = row.items
      ? {
          ...row,
          items: agreed(
            row.items,
            theirs.map((t) => t?.items ?? []),
          ),
        }
      : row;
    return row.label.startsWith("Automatic · ") && theirs.some((t) => t?.label !== row.label)
      ? { ...next, label: "Automatic" }
      : next;
  });

/** One selected item for each model the rest were made on, as Automatic follows an item's model. */
const others = (sel: Applied) => {
  const seen = new Set([sel.picked[0]?.model]);
  return sel.picked.filter((m) => !seen.has(m.model) && seen.add(m.model));
};

/** The first item's Animate choices, each run on every selected item in one request. */
export const animateItems = (sel: Applied): MenuItem[] =>
  agreed(
    sel.actions.menus.animate(sel.picked[0]!, false, { items: sel.picked, done: sel.keep }),
    others(sel).map((m) => sel.actions.menus.animate(m, false)),
  ).filter((i) => !i.label.includes("Composer") && !/^(Custom|Check Prompt)/.test(i.label));

/** What Animate's own label runs on several items at once, where the assistant can write their motion. */
export const animateDefault = (sel: Applied): Partial<MenuItem> => {
  const { animate } = sel.actions.menus;
  return sel.picked[0] && animate.canRunAll(sel.picked[0])
    ? {
        description: ABOUT.animateEach,
        split: true,
        onSelect: () => animate.runAll({ items: sel.picked, done: sel.keep }),
      }
    : {};
};

/** Edit's choices, each run on every selected image or clip; for images, Reference in Composer takes them all at once. */
export const editItems = (sel: Applied, reference: (sel: Applied) => void): MenuItem[] => {
  const rows = agreed(
    applied(
      sel,
      (m) => sel.actions.menus.edit(m, false),
      (i) => i.checked !== undefined || !!i.section?.includes("Model"),
    ),
    others(sel).map((m) => sel.actions.menus.edit(m, false)),
  )
    .filter(
      (i) =>
        (i.label === REFERENCE && sel.picked[0]?.kind === "image") ||
        (i.label !== REFERENCE &&
          !i.label.startsWith("Check Prompt") &&
          !i.label.includes("Composer") &&
          i.label !== "Custom…" &&
          i.label !== "Paint Mask…"),
    )
    .map((i) => (i.label === REFERENCE ? { ...i, onSelect: () => reference(sel) } : i));
  const clips = sel.picked.length;
  if (sel.picked[0]?.kind !== "video" || clips < 2 || clips > JOIN_MOST) return rows;
  // Among the clip's other new versions, A–Z.
  return rows.toSpliced(
    rows.findIndex((i) => i.label === "Reverse"),
    0,
    {
      label: "Join Clips…",
      description: "Plays them as one new video.",
      icon: <Icon of={ListVideo} />,
      onSelect: () => {
        // The order they were chosen in, which the dialog can change.
        const chosen = [...selection("video")];
        openJoin(
          sel.picked.toSorted((a, b) => chosen.indexOf(a.id) - chosen.indexOf(b.id)),
          () => sel.keep([]),
        );
      },
    },
  );
};
const REFERENCE = "Reference in Composer";

/** Opens the composer once and adds each selected image as a reference, in order. */
export function useReferenceSelected() {
  const navigate = useNavigate();
  return (sel: Applied) => {
    void (async () => {
      for (const m of sel.picked) await addItemReference(m);
    })().catch(referenceFailed);
    sel.keep([]);
    navigate("/create");
  };
}

/** Upscale's models and sizes for the selected items, built from the upscalers that can grow them. */
export function upscaleItems(sel: Applied): MenuItem[] {
  const growable = sel.picked.filter((m) => sel.actions.menus.upscale.grows(m));
  if (!growable.length) return [];
  const smallest = [...growable].sort((a, b) => a.width * a.height - b.width * b.height)[0]!;
  const all = sel.actions.menus.upscale(smallest);
  const models: MenuItem[] = [];
  const sizes: MenuItem[] = [];
  let section = "";
  for (const row of all) {
    if (row.section) section = row.section;
    if (section === "Model") models.push(row);
    else if (section === "Size") sizes.push(row);
  }
  const runModel = (label: string) => () => {
    for (const m of growable) {
      const row = sel.actions.menus.upscale(m).find((r) => r.label === label && !r.disabled);
      row?.onSelect?.();
    }
    sel.keep([]);
  };
  const wired = models
    .filter((r) => r.label !== "Choose…")
    .map((r) => ({ ...r, hint: undefined, onSelect: runModel(r.label) }));
  const sameSize = growable.every(
    (m) => m.width === smallest.width && m.height === smallest.height,
  );
  return [
    ...wired,
    ...(wired.length >= 2 ? [chooseModels("Upscale", wired)] : []),
    ...sizes.map((r) => ({ ...r, hint: sameSize ? r.hint : undefined })),
  ];
}

export const recreateItems = (sel: Applied, each: Each): MenuItem[] => {
  const base = applied(sel, sel.actions.menus.recreate, (i) => !!i.toggle);
  const iconOf = (label: string) => base.find((i) => i.label === label)?.icon;
  // Run Again's models apply to each item, Original Model running each on its own; an item made on
  // the model picked has it as its Original Model. Choose… runs the models ticked from the
  // first item's list the same way.
  const runAgain = base.find((i) => i.label === "Run Again");
  const onModel = (label: string) => () => {
    for (const m of sel.picked) {
      const rows = at(sel.actions.menus.recreate(m), ["Run Again"])?.items ?? [];
      const row =
        rows.find((x) => x.label === label && !x.disabled) ??
        rows.find((x) => x.label === "Original Model" && x.hint === label);
      row?.onSelect?.();
    }
    sel.keep([]);
  };
  const row = (i: MenuItem): MenuItem =>
    // Same Seed keeps the seed of each item that has one.
    i.toggle
      ? { ...i, disabled: !sel.picked.some((m) => m.settings.seed) }
      : i.onSelect && !i.disabled
        ? { ...i, onSelect: onModel(i.label) }
        : i;
  const models = runAgain?.items?.filter((i) => i.label !== "Choose…" && !i.toggle).map(row) ?? [];
  const runnable = sel.picked.some((m) => m.prompt);
  const more = base.find((i) => i.label === "More Like This" && !i.disabled);
  return [
    // More Like This writes for each item from its own prompt.
    ...(more ? [{ ...more, onSelect: () => (more.onSelect?.(), sel.keep([])) }] : []),
    runAgain?.items
      ? {
          ...runAgain,
          split: true,
          disabled: !runnable,
          onSelect: each((m) => m.prompt && sel.actions.again(m, keptSeed(m))),
          items: runAgain.items.map((i) =>
            i.label === "Choose…" ? { ...i, ...chooseModels("Run", models) } : row(i),
          ),
        }
      : {
          label: "Run Again",
          description: ABOUT.runAgain,
          icon: iconOf("Run Again"),
          disabled: !runnable,
          onSelect: each((m) => m.prompt && sel.actions.again(m, keptSeed(m))),
        },
  ];
};

/** Compare, for 2 or more selected images, opening the comparison it makes. */
export function useCompareSelected() {
  const me = useMe(),
    compare = useCompareMedia(),
    navigate = useNavigate();
  return (sel: Applied): MenuItem | undefined =>
    hasPlugin(me, "compare") && sel.picked[0]?.kind === "image" && sel.picked.length >= 2
      ? {
          label: "Compare",
          onSelect: () =>
            void compare.mutate(sel.picked.map((m) => m.id)).then(({ id }) => {
              navigate(`/compare/${id}`);
            }, noop),
        }
      : undefined;
}

/**
 * Add to Collection, whose rows are the collections, with a box after those holding every item, then
 * a new one; given the selection's kind, Remove From Collection in a collection's view. Items chosen
 * by a query, or too many to ask about at once, show no boxes.
 */
export function useCollectionItems() {
  /** The items to tick by: up to the hundred one request takes. */
  const named = ({ ids }: HttpapiCollectionMediaFormInput) => (ids && ids.length <= 100 ? ids : []);
  const addTo = useAddToCollection(),
    removeFrom = useRemoveFromCollection(),
    collections = useCollections();
  // One hook serves a whole listing's menus, so it reads what the open one asks about.
  const [asked, setAsked] = createSignal<number[]>([], { ownedWrite: true });
  const holding = useCollectionsHolding(asked);
  const holds = (ids: number[], id: string) =>
    asked().join() === ids.join() && holding.isSuccess && !!holding.data?.includes(id);
  const toggle = (c: StoreCollection, ids: number[], kind?: Kind): void => {
    const media = { ids };
    const on = holds(ids, c.id);
    const change = (add: boolean) => {
      markHolding(ids, c.id, add);
      return (add ? addTo : removeFrom).mutate({ collection: c.id, media });
    };
    const undoMark = () => markHolding(ids, c.id, on);
    if (!on) return void change(true).catch(undoMark);
    void change(false).then(() => {
      if (kind && choices(kind).view === `collection:${c.id}`) setSelection(kind, []);
      undoable(`Removed from ${c.name}`, () => void change(true).catch(noop));
    }, undoMark);
  };
  const rows = (media: HttpapiCollectionMediaFormInput, kind?: Kind): MenuItem[] => [
    ...[...(collections.isSuccess ? (collections.data ?? []) : [])]
      .sort(byName)
      .map((c): MenuItem => {
        const ids = named(media);
        const add = (): void => void addTo.mutate({ collection: c.id, media }).catch(noop);
        const press = (): void => (ids.length ? toggle(c, ids, kind) : add());
        return {
          label: c.name,
          hint: String(c.count),
          ...(ids.length > 0 && { checked: holds(ids, c.id), toggle: true }),
          onSelect: press,
        };
      }),
    {
      divider: true,
      label: "New Collection…",
      icon: <Icon of={Plus} />,
      onSelect: () =>
        askText({
          title: "New Collection",
          label: "Name",
          action: "Create",
          refuse: taken(collections.data),
          run: (name) => void addTo.mutate({ name, media }).catch(noop),
        }),
    },
    ...(kind && choices(kind).view.startsWith("collection:")
      ? [
          {
            divider: true,
            label: "Remove From Collection",
            icon: <Icon of={BookmarkX} />,
            danger: true,
            onSelect: () => {
              const collection = choices(kind).view.slice(11),
                removed = [...selection(kind)];
              void removeFrom
                .mutate({ collection, media })
                .then(() => {
                  setSelection(kind, []);
                  // The collection's query no longer matches them, so Undo names them, a hundred a call.
                  undoable("Removed from collection", () => {
                    for (let i = 0; i < removed.length; i += 100)
                      void addTo
                        .mutate({ collection, media: { ids: removed.slice(i, i + 100) } })
                        .catch(noop);
                  });
                })
                .catch(noop);
            },
          },
        ]
      : []),
  ];
  return (media: HttpapiCollectionMediaFormInput, kind?: Kind): MenuItem => ({
    label: "Add to Collection",
    icon: <Icon of={FolderPlus} />,
    onOpen: () => setAsked(named(media)),
    get items() {
      return rows(media, kind);
    },
  });
}
