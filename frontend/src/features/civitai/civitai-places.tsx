import { BookmarkPlus, Pencil, Plus, Trash2 } from "lucide";
import { createMemo } from "solid-js";

import { useDeleteCivitaiList, useSaveCivitaiList } from "../../queries/civitai";
import { askText, confirmAction, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byLabel, group } from "../../ui/menu-items";
import { useHides } from "../browse/hides";
import { hiddenPlace, titled } from "../browse/place-menu";
import type { Saved } from "./civitai-lists";
import {
  type Filter,
  isMedia,
  openSaved,
  openSearch,
  openSearchOf,
  searchHolds,
  searchToSave,
  setView,
  showOnly,
  view,
} from "./civitai-options";
import { save, saveAction, unsave, type SavedPlaces } from "./civitai-saved-places";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Where Civitai is looking, laid out as the gallery's Show: the current place and its actions, All,
 * what the creators followed made and what was liked, then its collections and the creators, models
 * and searches saved, which open under any kind, making a place, and deleting the current collection
 * or search last.
 */
export function useCivitaiPlace(props: {
  saved: Saved;
  places: SavedPlaces;
  /** Opens a model's own page, as its place does under Models. */
  onModel: (model: { id: number; name: string }) => void;
}) {
  const hides = useHides("civitai");
  const saveList = useSaveCivitaiList(),
    removeList = useDeleteCivitaiList();
  const search = createMemo(() => openSearchOf(props.places.searches()));
  const list = () => (view.saved ? props.saved.lists().find((l) => l.id === view.list) : undefined);
  const listing = () => !view.saved && !view.following;
  // One model's own, saved or as More Images lists them, else a version's or post's.
  const part = () => (isMedia() ? (view.post ?? view.version)?.name : undefined);
  const model = () => {
    const own = listing() && !search() && !part() ? view.model : undefined;
    return own && (props.places.models().find((m) => m.key === String(own.id))?.name ?? own.name);
  };
  const creator = () => (listing() && !search() && !part() && !view.model ? view.creator : "");
  const all = () => listing() && !view.creator && !view.model && !part() && !search();
  const visiting = () => {
    if (!listing() || search()) return undefined;
    if (part()) return part();
    if (model()) return props.places.has("model", String(view.model!.id)) ? undefined : model();
    return creator() && !props.places.has("creator", creator()) ? creator() : undefined;
  };
  const title = () =>
    view.saved
      ? (list()?.name ?? "Liked")
      : view.following
        ? "Following"
        : (search()?.name ?? part() ?? model() ?? (creator() || "All"));

  /** Whether the title already says what a filter does: a creator's own place, or what a saved search holds. */
  const tells = (key: Filter) =>
    search() ? searchHolds(search()!.key, key) : key === "creator" && !!creator();

  const nameSearch = (of: { key: string; name: string }, saved: boolean) =>
    askText({
      title: saved ? "Rename Search" : "Save Search",
      label: "Name",
      action: saved ? "Rename" : "Save",
      initial: of.name,
      refuse: taken(props.places.searches(), saved ? of.name : undefined),
      run: (name) => {
        save("search", of.key, name);
        // Its tag goes by name under Models, so the search stays open there.
        if (!saved && isMedia()) setView({ tag: view.mediaTag?.name ?? "" });
      },
    });
  const nameList = (of?: { id: number; name: string }) =>
    askText({
      title: of ? "Rename Collection" : "New Collection",
      label: "Name",
      action: of ? "Rename" : "Create",
      initial: of?.name,
      refuse: taken(props.saved.lists(), of?.name),
      run: (name) =>
        void saveList
          .mutate({ id: of?.id, name })
          .then((l) => showOnly({ tab: view.tab, saved: true, list: l.id }))
          .catch(() => {}),
    });

  // The place's own non-destructive actions, Follow or Save Model first in a section of its own.
  const placeActions = (): MenuItem[] => [
    ...(search() ? [] : saveAction(props.places)),
    ...group([
      ...(list()
        ? [
            {
              label: "Rename Collection…",
              icon: <Icon of={Pencil} />,
              onSelect: () => nameList(list()),
            },
          ]
        : []),
      ...(search()
        ? [
            {
              label: "Rename Search…",
              icon: <Icon of={Pencil} />,
              onSelect: () => nameSearch(search()!, true),
            },
          ]
        : []),
    ]),
  ];
  const dangerActions = (): MenuItem[] => [
    ...(list()
      ? [
          {
            label: "Delete Collection",
            icon: <Icon of={Trash2} />,
            danger: true,
            onSelect: () => {
              const { id, name } = list()!;
              confirmAction({
                title: "Delete Collection",
                action: "Delete",
                body: `“${name}” is deleted; what is in it stays liked.`,
                danger: true,
                run: () => {
                  setView({ list: undefined });
                  void removeList.mutate(id).catch(() => {});
                },
              });
            },
          },
        ]
      : []),
    ...(search()
      ? [
          {
            label: "Delete Search",
            icon: <Icon of={Trash2} />,
            danger: true,
            onSelect: () => {
              const { key, name } = search()!;
              confirmAction({
                title: "Delete Search",
                action: "Delete",
                body: `${name} is deleted; the listing stays as it is.`,
                danger: true,
                run: () => unsave("search", key),
              });
            },
          },
        ]
      : []),
  ];
  const actions = (): MenuItem[] => [...placeActions(), ...group(dangerActions())];
  const items = (): MenuItem[] => [
    // One the rows below don't show: a model or creator not saved, or a post's pictures.
    ...(visiting() ? [{ label: visiting()!, checked: true }] : []),
    {
      divider: Boolean(visiting()),
      label: "All",
      checked: all(),
      onSelect: () => showOnly({ tab: view.tab }),
    },
    {
      label: "Following",
      checked: view.following,
      onSelect: () => showOnly({ tab: view.tab, following: true }),
    },
    {
      label: "Liked",
      checked: view.saved && !list(),
      onSelect: () => showOnly({ tab: view.tab, saved: true }),
    },
    ...titled(
      "Collections",
      byLabel(props.saved.lists()).map((l) => ({
        label: l.name,
        checked: view.saved && l.id === view.list,
        onSelect: () => showOnly({ tab: view.tab, saved: true, list: l.id }),
      })),
    ),
    ...titled(
      "Creators",
      byLabel(
        props.places.creators().map((name) => ({
          label: name,
          checked: same(name, creator()),
          onSelect: () => openSaved({ creator: name }),
        })),
      ),
    ),
    ...titled(
      "Models",
      byLabel(props.places.models()).map((m) => ({
        label: m.name,
        checked: !!model() && m.key === String(view.model?.id),
        onSelect: () => {
          const model = { id: Number(m.key), name: m.name };
          openSaved({ model });
          if (view.tab === "models") props.onModel(model);
        },
      })),
    ),
    ...titled(
      "Searches",
      byLabel(props.places.searches()).map((p) => ({
        label: p.name,
        checked: p.key === search()?.key,
        onSelect: () => openSearch(p.key),
      })),
    ),
    ...hiddenPlace("civitai", hides.items(), {
      media: "Images & Videos",
      model: "Models",
      creator: "Creators",
    }),
    // Making a place.
    {
      divider: true,
      label: "New Collection…",
      icon: <Icon of={Plus} />,
      onSelect: () => nameList(),
    },
    ...(!search() && searchToSave()
      ? [
          {
            label: "Save Search…",
            icon: <Icon of={BookmarkPlus} />,
            onSelect: () => nameSearch(searchToSave()!, false),
          },
        ]
      : []),
  ];
  /** The name of the tag an open search filters images and videos by where it has no ID for it. */
  const tag = () =>
    (isMedia() && !view.mediaTag && new URLSearchParams(search()?.key).get("tag")) || undefined;
  return { title, tells, items, actions, tag };
}
