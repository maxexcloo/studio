import { BookmarkPlus, Pencil, Plus, Trash2 } from "lucide";

import {
  useCivitaiPages,
  useDeleteCivitaiList,
  useDeleteCivitaiPage,
  useSaveCivitaiList,
  useSaveCivitaiPage,
} from "../../queries/civitai";
import { ready } from "../../queries/client";
import { askText, confirmAction, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { byLabel, group } from "../../ui/menu-items";
import { useHides } from "../browse/hides";
import { hiddenPlace, titled } from "../browse/place-menu";
import { followAction, type Following } from "./civitai-following";
import type { Saved } from "./civitai-lists";
import {
  type Filter,
  isMedia,
  openPath,
  SEARCHED,
  setView,
  showOnly,
  view,
} from "./civitai-options";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Where Civitai is looking, for the kind shown, laid out as the gallery's Show: the current place
 * and its actions, All, the creators followed and what was liked, then its collections and saved
 * searches, making a place, and deleting the current collection or search last.
 */
export function useCivitaiPlace(props: {
  saved: Saved;
  following: Following;
  /** The listing on screen as a search to save, where it can be. */
  listing: () => { name: string; path: string } | undefined;
}) {
  const pages = useCivitaiPages();
  const hides = useHides("civitai");
  const savePage = useSaveCivitaiPage(),
    removePage = useDeleteCivitaiPage(),
    saveList = useSaveCivitaiList(),
    removeList = useDeleteCivitaiList();
  // Each tab lists the searches saved of its kind.
  const searches = () => (ready(pages) ?? []).filter((p) => p.path.startsWith(`/${view.tab}?`));
  const search = () => searches().find((p) => p.path === props.listing()?.path);
  const list = () => (view.saved ? props.saved.lists().find((l) => l.id === view.list) : undefined);
  // A model's images or videos, as More Images lists them.
  const model = () => (isMedia() ? (view.post ?? view.version ?? view.model)?.name : undefined);
  const all = () => !view.following && !view.saved && !view.creator && !model() && !search();
  const visiting = () =>
    view.saved || view.following || search() ? undefined : (model() ?? (view.creator || undefined));
  const title = () =>
    view.saved
      ? (list()?.name ?? "Liked")
      : view.following
        ? "Following"
        : (model() ?? search()?.name ?? (view.creator || "All"));

  /** Whether the title already says what a filter does: a creator's own place, or all a saved search holds. */
  const tells = (key: Filter) =>
    !view.saved &&
    !view.following &&
    !model() &&
    (search() ? SEARCHED.includes(key) : key === "creator");

  const nameSearch = (page: { id: string; name: string; path: string }, saved: boolean) =>
    askText({
      title: saved ? "Rename Search" : "Save Search",
      label: "Name",
      action: saved ? "Rename" : "Save",
      initial: page.name,
      refuse: taken(ready(pages) ?? [], saved ? page.name : undefined),
      run: (name) => void savePage.mutate({ ...page, name }).catch(() => {}),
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

  const following = (): MenuItem => {
    const names = props.following.names();
    const row = {
      label: "Following",
      checked: view.following || props.following.has(view.creator),
      onSelect: () => showOnly({ tab: view.tab, following: true }),
    };
    // Clicking Following opens Newest From All directly; the chevron opens individual creators.
    return names.length
      ? {
          ...row,
          split: true,
          items: byLabel(
            names.map((name) => ({
              label: name,
              checked: !view.following && !view.saved && same(name, view.creator),
              onSelect: () => showOnly({ tab: view.tab, creator: name }),
            })),
          ),
        }
      : row;
  };
  // The place's own non-destructive actions, Follow first in a section of its own.
  const placeActions = (): MenuItem[] => [
    ...followAction(props.following),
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
              const { id, name } = search()!;
              confirmAction({
                title: "Delete Search",
                action: "Delete",
                body: `${name} is deleted; the listing stays as it is.`,
                danger: true,
                run: () => void removePage.mutate(id).catch(() => {}),
              });
            },
          },
        ]
      : []),
  ];
  const actions = (): MenuItem[] => [...placeActions(), ...group(dangerActions())];
  const items = (): MenuItem[] => [
    // One the rows below don't show: a model's or post's pictures, or a creator.
    ...(visiting() ? [{ label: visiting()!, checked: true }] : []),
    {
      divider: Boolean(visiting()),
      label: "All",
      checked: all(),
      onSelect: () => showOnly({ tab: view.tab }),
    },
    following(),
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
      "Saved Searches",
      byLabel(searches()).map((p) => ({
        label: p.name,
        checked: p.id === search()?.id,
        onSelect: () => openPath(p.path),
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
    ...(!search() && props.listing()
      ? [
          {
            label: "Save Search…",
            icon: <Icon of={BookmarkPlus} />,
            onSelect: () => nameSearch({ id: crypto.randomUUID(), ...props.listing()! }, false),
          },
        ]
      : []),
  ];
  return { title, tells, items, actions };
}
