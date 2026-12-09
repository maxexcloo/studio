import { useNavigate } from "@solidjs/router";
import { toast } from "solid-sonner";
import type { LibraryEntry } from "studio-web/types";

import { copy } from "../../lib/clipboard";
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

/** Every record's menu, in one order: Use in Composer, Edit…, Copy ID, Download, Duplicate…, Versions…, Delete. */
export function useRecordMenu() {
  const navigate = useNavigate();
  const remove = useDeleteItem();
  const save = useSaveItem();
  return (e: LibraryEntry, extra: MenuItem[] = []): MenuItem[] => [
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
    { label: "Edit…", onSelect: () => openEditor({ entry: e }) },
    ...extra,
    {
      label: "Copy ID",
      onSelect: () => {
        void copy(e.id);
        toast(`Copied ${e.id}`);
      },
    },
    { label: "Download", onSelect: () => exportEntry(e) },
    { label: "Duplicate…", onSelect: () => openEditor({ entry: blank(e.kind, e), isNew: true }) },
    { label: "Versions…", onSelect: () => openEditor({ entry: e, versions: true }) },
    {
      label: "Delete",
      danger: true,
      divider: true,
      onSelect: () => {
        void remove.mutate(e).then(() =>
          toast(`Deleted ${e.name}`, {
            action: { label: "Undo", onClick: () => save.mutate({ ...e, version: 0 }) },
          }),
        );
      },
    },
  ];
}
