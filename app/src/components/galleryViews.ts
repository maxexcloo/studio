import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { queries } from "studio-web";
import type { StoreGalleryFilterInput } from "studio-web/types";

// Gallery's view select: saved views and collections after the built-in views, the actions that
// save, rename and delete them, and Add to Collection for a selection.
import { stateOf, storedFilter, useGalleryLists } from "@/data/galleryViews";
import { type GalleryState, initialGallery } from "@/state/gallery";
import { confirm, prompt } from "@/ui/feedback";
import type { Action } from "@/ui/types";

export function useGalleryViews(state: GalleryState, change: (next: GalleryState) => void) {
  const { addMembers, collections, remove, saveCollection, saveView, views } = useGalleryLists();
  const savedView = views.find((view) => view.id === state.saved);
  const collection = collections.find((each) => each.id === state.collection);
  const value = savedView
    ? `view:${savedView.id}`
    : collection && !state.saved
      ? `collection:${collection.id}`
      : state.view;

  const options = [
    ...views.map((view) => ({
      icon: "filter" as const,
      label: view.name,
      value: `view:${view.id}`,
    })),
    ...collections.map((each) => ({
      icon: "bookmark" as const,
      label: `${each.name} (${each.count})`,
      value: `collection:${each.id}`,
    })),
  ];

  /** Handles a saved view or collection choice; false for the built-in views. */
  const choose = (choice: string) => {
    const [kind, id] = choice.split(":");
    const view = kind === "view" && views.find((each) => each.id === id);
    if (view) change(stateOf(view));
    else if (kind === "collection" && id) change({ ...initialGallery, collection: id });
    else return false;
    return true;
  };

  const newCollection = async (mediaIds?: number[], then?: () => void) => {
    const title = "New Collection";
    const name = await prompt({ confirm: "Create", placeholder: "Name", title });
    if (name) saveCollection.mutate({ mediaIds, name }, { onSuccess: () => then?.() });
  };

  const current = savedView
    ? { id: savedView.id, kind: "view" as const, name: savedView.name, noun: "View" }
    : collection
      ? {
          id: collection.id,
          kind: "collection" as const,
          name: collection.name,
          noun: "Collection",
        }
      : undefined;

  const rename = async () => {
    if (!current) return;
    const name = await prompt({
      confirm: "Rename",
      title: `Rename ${current.noun}`,
      value: current.name,
    });
    if (!name || name === current.name) return;
    // Renaming keeps the saved filter as stored, not the gallery's current choices.
    if (savedView)
      saveView.mutate({
        filters: (savedView.filters ?? {}) as StoreGalleryFilterInput,
        id: savedView.id,
        name,
      });
    else saveCollection.mutate({ id: current.id, name });
  };
  const deleteCurrent = async () => {
    if (!current) return;
    const message =
      current.kind === "view" ? current.name : `${current.name}. Its media stays in the gallery.`;
    if (await confirm({ confirm: "Delete", message, title: `Delete ${current.noun}` }))
      remove.mutate(current, { onSuccess: () => change(initialGallery) });
  };

  const compare = useQuery(queries.me()).data?.enabledPlugins?.includes("compare");
  const viewActions: Action[] = [
    ...(compare
      ? [
          {
            icon: "compare" as const,
            key: "comparison-list",
            onPress: () => router.push("/compare"),
            title: "Open Comparisons",
          },
        ]
      : []),
    {
      icon: "add",
      key: "save-view",
      onPress: async () => {
        const name = await prompt({ confirm: "Save", placeholder: "Name", title: "Save View" });
        if (name)
          saveView.mutate(
            { filters: storedFilter(state), name },
            { onSuccess: (view) => change({ ...state, saved: view.id }) },
          );
      },
      title: "Save View",
    },
    {
      icon: "bookmark",
      key: "new-collection",
      onPress: () => void newCollection(),
      title: "New Collection…",
    },
    ...(current
      ? [
          {
            icon: "edit" as const,
            key: "rename",
            onPress: () => void rename(),
            title: `Rename ${current.noun}`,
          },
          {
            destructive: true,
            icon: "trash" as const,
            key: "delete-view",
            onPress: () => void deleteCurrent(),
            title: `Delete ${current.noun}`,
          },
        ]
      : []),
  ];

  /** Adds media to a collection; the selection ends once Studio has saved it. */
  const addTo = (id: string, ids: number[], then: () => void) =>
    addMembers.mutate({ id, ids }, { onSuccess: then });

  /** Add to Collection: each collection, then a new one. */
  const addToCollection = (ids: number[], then: () => void): Action => ({
    icon: "bookmark",
    key: "collect",
    menu: [
      ...collections.map((each) => ({
        key: each.id,
        onPress: () => addTo(each.id, ids, then),
        title: each.name,
      })),
      {
        icon: "add",
        key: "new",
        onPress: () => void newCollection(ids, then),
        title: "New Collection…",
      },
    ],
    onPress: () => undefined,
    title: "Add to Collection",
  });

  return { addToCollection, choose, options, value, viewActions };
}
