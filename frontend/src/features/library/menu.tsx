import { useNavigate } from "@solidjs/router";
import { useMutation } from "@tanstack/solid-query";
import {
  BadgeCheck,
  Copy,
  CopyPlus,
  Download,
  Eye,
  FileUp,
  History,
  Pencil,
  Trash2,
  WandSparkles,
} from "lucide";

import type { LibraryEntry } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { collate } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import {
  loadedIds,
  type LibraryKind,
  useDeleteItem,
  useMarkReviewed,
  useSaveItem,
} from "../../queries/library";
import { isAdmin, useMe } from "../../queries/settings";
import { confirmAction } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { save as saveFile } from "../gallery/share";
import { usable, useInComposer, useLoraKind } from "./compose";
import { blank, openEditor } from "./editor";
import { unreviewed, waiting } from "./review";

/** Downloads a record as the JSON the Library stores. */
function exportEntry(e: LibraryEntry) {
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(e, null, 2)}\n`], { type: "application/json" }),
  );
  saveFile(url, `${e.id.replace(/[^\w.-]+/g, "-")}.json`);
  URL.revokeObjectURL(url);
}

/** Reads a record Download saved, of one kind. */
async function readEntry(file: File, kind: string) {
  let e: Partial<LibraryEntry>;
  try {
    e = JSON.parse(await file.text());
  } catch {
    throw new Error(`${file.name} isn't a record Studio downloaded.`);
  }
  if (e.kind !== kind || typeof e.id !== "string" || typeof e.name !== "string")
    throw new Error(`${file.name} isn't one of these records.`);
  return e as LibraryEntry;
}

/** A Browse entry among a toolbar's other actions, named for what it does there. */
export const browseRow = (item: MenuItem): MenuItem => ({
  ...item,
  label: `Browse ${item.label}`,
  description: undefined,
  section: undefined,
});

/** Import Record…, for those who may change the kind: a file Download saved, opened as a new record to check before Create. */
export function useImportRecord(kind: string): () => MenuItem[] {
  const me = useMe();
  const read = useMutation(() => ({
    mutationFn: (file: File) => readEntry(file, kind),
    onSuccess: (e: LibraryEntry) =>
      openEditor({
        entry: { ...blank(kind, e), id: e.id, name: e.name },
        isNew: true,
        imported: true,
      }),
  }));
  const item: MenuItem = {
    label: "Import Record…",
    icon: <Icon of={FileUp} />,
    onSelect: () => {
      const input = Object.assign(document.createElement("input"), {
        type: "file",
        accept: ".json,application/json",
      });
      input.onchange = () => input.files?.[0] && read.mutate(input.files[0]);
      input.click();
    },
  };
  return () => (isAdmin(me) ? [item] : []);
}

/**
 * Every record's menu, each group A–Z: any settings; Edit and Use in Composer (`use` for a model);
 * the rest with the kind's own; the kind's own group; then Delete. Records the account may not change offer Show.
 */
export function useRecordMenu() {
  const navigate = useNavigate();
  const remove = useDeleteItem();
  const save = useSaveItem();
  const mark = useMarkReviewed();
  const kindOf = useLoraKind();
  const me = useMe();
  return (
    e: LibraryEntry,
    extra: MenuItem[] = [],
    group: MenuItem[] = [],
    settings: MenuItem[] = [],
    use?: () => void,
  ): MenuItem[] => {
    const edit = isAdmin(me);
    const own: MenuItem[] = [...extra];
    // An ID is an administrator's to see, as in the editor.
    if (edit)
      own.push({ label: "Copy ID", icon: <Icon of={Copy} />, onSelect: () => void copy(e.id) });
    own.push({ label: "Download", icon: <Icon of={Download} />, onSelect: () => exportEntry(e) });
    if (edit && !["loras", "models"].includes(e.kind))
      own.push({
        label: "Duplicate…",
        description: "Opens a copy to save as new.",
        icon: <Icon of={CopyPlus} />,
        onSelect: () => {
          // The first of id-copy, id-copy-2 and so on that no record has.
          const taken = loadedIds(e.kind as LibraryKind);
          let id = `${e.id}-copy`;
          for (let n = 2; taken.has(id); n++) id = `${e.id}-copy-${n}`;
          openEditor({ entry: { ...blank(e.kind, e), id }, isNew: true });
        },
      });
    if (edit && waiting(e))
      own.push({
        label: "Mark Reviewed",
        icon: <Icon of={BadgeCheck} />,
        onSelect: () => void mark.mutate(e).catch(() => {}),
      });
    if (edit && e.version > 1)
      own.push({
        label: "Versions…",
        description: "Shows versions to restore.",
        icon: <Icon of={History} />,
        onSelect: () => openEditor({ entry: e, versions: true }),
      });
    const compose = usable(e)
      ? () => {
          useInComposer(e, kindOf(e));
          navigate("/create");
        }
      : use;
    return [
      ...settings,
      {
        label: edit ? "Edit" : "Show",
        icon: <Icon of={edit ? Pencil : Eye} />,
        divider: !!settings.length,
        onSelect: () => openEditor({ entry: e }),
      },
      ...(compose
        ? [
            {
              // An administrator tries a record no one has reviewed before choosers offer it.
              label: unreviewed(e) ? "Try" : "Use in Composer",
              description: "Applies it to your draft.",
              icon: <Icon of={WandSparkles} />,
              onSelect: compose,
            },
          ]
        : []),
      ...own
        .sort((a, b) => collate(a.label, b.label))
        .map((item, i) => (i ? item : { ...item, divider: true })),
      ...group
        .filter((item) => !item.danger)
        .map((item, i) => (i ? item : { ...item, divider: true })),
      // The kind's destructive actions join Delete in one last group.
      ...[
        ...group.filter((item) => item.danger),
        ...(edit
          ? [
              {
                label: "Delete",
                icon: <Icon of={Trash2} />,
                danger: true,
                onSelect: () => {
                  // An installed LoRA's file goes with it, which no Undo brings back.
                  if (e.kind === "loras" && e.installed)
                    return confirmAction({
                      title: "Delete LoRA",
                      action: "Delete",
                      danger: true,
                      body: `${e.name} is deleted from the Library and its file is removed from disk.`,
                      run: () => void remove.mutate(e).catch(() => {}),
                    });
                  void remove
                    .mutate(e)
                    .then(() =>
                      undoable(`Deleted ${e.name}`, () =>
                        save.mutate({ ...e, version: 0, review: !!e.reviewed }),
                      ),
                    );
                },
              },
            ]
          : []),
      ].map((item, i) => ({ ...item, divider: i === 0 })),
    ];
  };
}
