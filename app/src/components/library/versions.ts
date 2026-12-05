// A record's Versions section: each earlier version with when it was saved and Restore, which
// saves it again as the newest version, so a restore can itself be undone the same way.
import { useState } from "react";

import type { LibraryEntry } from "@/data/library";
import { useRestoreVersion, useVersions } from "@/data/libraryHistory";
import { dateLabel } from "@/data/settings";
import { notify } from "@/ui/feedback";
import type { Field, FormSection } from "@/ui/types";

export function useVersionsSection(
  entry: LibraryEntry | undefined,
  canEdit: boolean,
): FormSection[] {
  const [open, setOpen] = useState(false);
  const list = useVersions(entry?.kind ?? "", entry?.id ?? "", Boolean(entry) && open);
  const restore = useRestoreVersion();
  if (!entry) return [];
  if (!open)
    return [
      {
        fields: [
          {
            action: {
              icon: "history",
              key: "versions",
              onPress: () => setOpen(true),
              title: "Show Versions",
            },
            id: "show-versions",
            kind: "button",
          },
        ],
        id: "versions",
        title: "Versions",
      },
    ];
  const earlier = list.versions.filter((each) => each.version !== entry.version);
  const rows: Field[] = earlier.map((each) => ({
    action: {
      disabled: !canEdit || restore.isPending,
      key: `restore-${each.version}`,
      onPress: () =>
        restore.mutate(
          { entry, from: each.version },
          { onSuccess: () => notify(`Restored Version ${each.version}`, "success") },
        ),
      title: "Restore",
    },
    description: [each.name, dateLabel(each.savedAt)].filter(Boolean).join(" · "),
    id: `version-${each.version}`,
    kind: "button",
    label: `Version ${each.version}`,
  }));
  const more: Field[] = list.hasNextPage
    ? [
        {
          action: {
            disabled: list.isFetchingNextPage,
            key: "older",
            onPress: () => void list.fetchNextPage(),
            title: "Show Older",
          },
          id: "older",
          kind: "button",
        },
      ]
    : [];
  const footer = list.failed
    ? "Versions could not load."
    : !list.isPending && earlier.length === 0
      ? "No earlier versions."
      : undefined;
  return [{ fields: [...rows, ...more], footer, id: "versions", title: "Versions" }];
}
