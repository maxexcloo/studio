import { useNavigate } from "@solidjs/router";
import { createSignal } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { undoable } from "../../lib/undo";
import { useDeleteItem, useSaveItem } from "../../queries/library";
import type { MenuItem } from "../../ui/menu";
import { dataOf, overwrites } from "../composer/preset-data";
import { LoadConfirm } from "../composer/presets";
import { usable, useInComposer } from "./compose";
import { blank, openEditor } from "./editor";
import { useCanEdit } from "./parts";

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

const [loading, setLoading] = createSignal<LibraryEntry | null>(null);

/** Use in Composer's Replace confirm, for a preset that would replace what the composer holds. */
export function UseConfirm() {
  const navigate = useNavigate();
  return (
    <LoadConfirm
      preset={loading()}
      onClose={() => setLoading(null)}
      onLoaded={() => navigate("/create")}
    />
  );
}

/**
 * Every record's menu: Use in Composer and Edit, then the rest and the kind's own A–Z, then the
 * kind's own group in its order, then Delete. Records the account may not change offer Show.
 */
export function useRecordMenu() {
  const navigate = useNavigate();
  const remove = useDeleteItem();
  const save = useSaveItem();
  const canEdit = useCanEdit();
  return (e: LibraryEntry, extra: MenuItem[] = [], group: MenuItem[] = []): MenuItem[] => {
    const edit = canEdit(e.kind);
    const own: MenuItem[] = [...extra];
    if (e.kind !== "people")
      own.push(
        { label: "Copy ID", onSelect: () => void copy(e.id) },
        { label: "Download", onSelect: () => exportEntry(e) },
      );
    if (edit && !["loras", "models", "people"].includes(e.kind))
      own.push({
        label: "Duplicate…",
        onSelect: () => openEditor({ entry: blank(e.kind, e), isNew: true }),
      });
    if (edit && e.version > 1)
      own.push({ label: "Versions…", onSelect: () => openEditor({ entry: e, versions: true }) });
    return [
      ...(usable(e)
        ? [
            {
              label: "Use in Composer",
              onSelect: () => {
                if (e.kind === "presets" && overwrites(dataOf(e))) return void setLoading(e);
                useInComposer(e);
                navigate("/create");
              },
            },
          ]
        : []),
      { label: edit ? "Edit" : "Show", onSelect: () => openEditor({ entry: e }) },
      ...own.sort((a, b) => a.label.localeCompare(b.label)),
      ...group.map((item, i) => (i ? item : { ...item, divider: true })),
      ...(edit
        ? [
            {
              label: "Delete",
              danger: true,
              divider: true,
              onSelect: () => {
                void remove
                  .mutate(e)
                  .then(() =>
                    undoable(`Deleted ${e.name}`, () => save.mutate({ ...e, version: 0 })),
                  );
              },
            },
          ]
        : []),
    ];
  };
}
