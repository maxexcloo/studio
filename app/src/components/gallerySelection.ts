// Gallery's Photos-style selection: picking media and failed runs, quick selects (All, Failed,
// None) and what the selection can do: rate, collect, reference, recreate, retry, export, delete.
import { useMutation } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { api } from "studio-web";

import type { useMediaActions } from "@/actions";
import { exportZip } from "@/data/export";
import type { Entry } from "@/data/galleryEntries";
import { useQueue } from "@/data/queue";
import { notify, share, tap } from "@/ui/feedback";
import type { Action, MenuProps } from "@/ui/types";

import { reportOutcomes } from "./outcomes";

/** Studio exports at most this many items in one ZIP. */
const EXPORT_LIMIT = 100;

type Options = {
  actions: ReturnType<typeof useMediaActions>;
  addToCollection: (ids: number[], then: () => void) => Action;
  entries: Entry[];
  /** What the gallery shows; a change ends the selection. */
  scope: string;
  trash: boolean;
};

export function useGallerySelection({ actions, addToCollection, entries, scope, trash }: Options) {
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [shown, setShown] = useState(scope);
  if (shown !== scope) {
    setShown(scope);
    setSelected(null);
  }
  const { retry } = useQueue();
  const recreate = useMutation({
    mutationFn: (ids: number[]) => api.request("POST /api/media/recreate", { body: { ids } }),
    // The new runs arrive in Create's feed through their events.
    onSuccess: () => router.navigate("/create"),
  });
  const exporting = useMutation({
    mutationFn: exportZip,
    onSuccess: (file) => file && share({ title: "Studio Export", url: file }),
  });

  const chosen = entries.filter((entry) => selected?.has(entry.key));
  const media = chosen.flatMap((entry) => (entry.type === "media" ? [entry.item] : []));
  const runs = chosen.flatMap((entry) => (entry.type === "failed" ? [entry.job.id] : []));
  const end = () => setSelected(null);
  /** Only failed runs are chosen, which only Retry acts on. */
  const none = media.length === 0;
  const pick = (keep: (entry: Entry) => boolean) => {
    tap();
    setSelected(new Set(entries.filter(keep).map((entry) => entry.key)));
  };
  const failed = entries.some((entry) => entry.type === "failed");
  const toggle = (key: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const quick = (inSelection: boolean): Action[] => [
    { key: "all", onPress: () => pick(() => true), title: "Select All" },
    {
      disabled: !failed,
      key: "failed",
      onPress: () => pick((entry) => entry.type === "failed"),
      title: "Select Failed",
    },
    inSelection
      ? { key: "none", onPress: () => setSelected(new Set()), title: "Select None" }
      : { key: "items", onPress: () => setSelected(new Set()), title: "Select Items" },
  ];

  /** The toolbar's Select menu, before selecting. */
  const selectMenu: MenuProps = { actions: quick(false), icon: "select", label: "Select" };

  const retryRuns = () =>
    retry.mutate(runs, {
      onSuccess: (outcomes) => {
        if (reportOutcomes(outcomes, runs.length, "retried", "Retrying")) end();
      },
    });
  const exportMedia = () => {
    if (media.length > EXPORT_LIMIT)
      return notify(`Export up to ${EXPORT_LIMIT} items at a time.`, "warning");
    exporting.mutate(
      media.map((item) => item.id),
      { onSuccess: end },
    );
  };

  const more: Action[] = [
    ...(media.length
      ? [
          {
            icon: "reference" as const,
            key: "reference",
            onPress: () => (actions.reference(media), end()),
            title: "Use as Reference",
          },
          {
            disabled: recreate.isPending,
            icon: "vary" as const,
            key: "recreate",
            onPress: () =>
              recreate.mutate(
                media.map((item) => item.id),
                { onSuccess: end },
              ),
            title: "Recreate",
          },
          {
            disabled: exporting.isPending,
            icon: "share" as const,
            key: "export",
            onPress: exportMedia,
            title: "Export",
          },
        ]
      : []),
    ...(runs.length
      ? [
          {
            disabled: retry.isPending,
            icon: "retry" as const,
            key: "retry",
            onPress: retryRuns,
            title: runs.length === 1 ? "Retry Run" : `Retry ${runs.length} Runs`,
          },
        ]
      : []),
  ];

  const selectionActions: Action[] = trash
    ? [
        {
          icon: "select",
          key: "quick",
          menu: quick(true),
          onPress: () => undefined,
          title: "Select",
        },
        {
          icon: "undo",
          key: "restore",
          onPress: () => actions.restoreAll(media, end),
          title: "Restore",
        },
        {
          destructive: true,
          icon: "trash",
          key: "purge",
          onPress: () => void actions.purge(media, end),
          title: "Delete",
        },
      ]
    : [
        {
          icon: "select",
          key: "quick",
          menu: quick(true),
          onPress: () => undefined,
          title: "Select",
        },
        {
          disabled: none,
          icon: "like",
          key: "like",
          onPress: () => void (none || (actions.rateAll(media, "like"), end())),
          title: "Like",
        },
        {
          disabled: none,
          icon: "dislike",
          key: "dislike",
          onPress: () => void (none || (actions.rateAll(media, "dislike"), end())),
          title: "Dislike",
        },
        {
          ...addToCollection(
            media.map((item) => item.id),
            end,
          ),
          disabled: none,
        },
        { icon: "more", key: "more", menu: more, onPress: () => undefined, title: "More" },
        {
          destructive: true,
          disabled: none,
          icon: "trash",
          key: "delete",
          onPress: () => void (none || actions.remove(media, end)),
          title: "Delete",
        },
      ];

  return {
    end,
    selectAll: () => pick(() => true),
    selectMenu,
    selected,
    selection: selected
      ? { actions: selectionActions, count: selected.size, onCancel: end }
      : undefined,
    toggle,
  };
}
