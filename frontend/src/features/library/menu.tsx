import { useNavigate } from "@solidjs/router";

import type { LibraryEntry } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { undoable } from "../../lib/undo";
import { useDeleteItem, useSaveItem } from "../../queries/library";
import type { MenuItem } from "../../ui/menu";
import { usable, useInComposer } from "./compose";
import { blank, openEditor } from "./editor";

/** Downloads a record as the JSON the Library stores. */
function exportEntry(e: LibraryEntry) {
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(e, null, 2)}\n`], { type: "application/json" }),
  );
  const a = Object.assign(document.createElement("a"), {
    href: url,
    download: `${e.id.replace(/[^\w.-]+/g, "-")}.json`,
  });
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Every record's menu: Use in Composer and Edit, then the rest and the kind's own A–Z, then the
 * kind's own group in its order, then Delete.
 */
export function useRecordMenu() {
  const navigate = useNavigate();
  const remove = useDeleteItem();
  const save = useSaveItem();
  return (e: LibraryEntry, extra: MenuItem[] = [], group: MenuItem[] = []): MenuItem[] => [
    ...(usable(e)
      ? [
          {
            label: "Use in Composer",
            onSelect: () => {
              useInComposer(e);
              navigate("/create");
            },
          },
        ]
      : []),
    { label: "Edit", onSelect: () => openEditor({ entry: e }) },
    ...[
      ...extra,
      { label: "Copy ID", onSelect: () => void copy(e.id) },
      { label: "Download", onSelect: () => exportEntry(e) },
      { label: "Duplicate…", onSelect: () => openEditor({ entry: blank(e.kind, e), isNew: true }) },
      { label: "Versions…", onSelect: () => openEditor({ entry: e, versions: true }) },
    ].sort((a, b) => a.label.localeCompare(b.label)),
    ...group.map((item, i) => (i ? item : { ...item, divider: true })),
    {
      label: "Delete",
      danger: true,
      divider: true,
      onSelect: () => {
        void remove
          .mutate(e)
          .then(() => undoable(`Deleted ${e.name}`, () => save.mutate({ ...e, version: 0 })));
      },
    },
  ];
}
