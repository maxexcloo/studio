import { useNavigate } from "@solidjs/router";
import { useMutation } from "@tanstack/solid-query";
import {
  BadgeCheck,
  Copy,
  CopyPlus,
  Download,
  FileUp,
  History,
  Pencil,
  TextQuote,
  Trash2,
  WandSparkles,
} from "lucide";

import type { LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { openEditor } from "../../../app/openers/record-editor";
import { type LibraryKind, wordsOf } from "../../../queries/library/library";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { byLabel, copyMenu, group, menuSection } from "../../../ui/menus/menu-items";
import { copy } from "../../../ui/notices/clipboard";
import { undoable } from "../../../ui/notices/undo";
import { usable, useLoraInComposer } from "../../composer/draft/library-record";
import { ABOUT } from "../../items/menus/about";
import { save as saveFile } from "../../items/send/share";
import { useMarkReviewed } from "../list/queries";
import { unreviewed, waiting } from "../list/review";
import { blank } from "./editor";
import { importRecords, readRecords } from "./import-records";
import { loadedIds, useDeleteItem, useSaveItem } from "./queries";

/** Downloads a record as the JSON the Library stores. */
function exportEntry(e: LibraryEntry) {
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(e, null, 2)}\n`], { type: "application/json" }),
  );
  saveFile(url, `${e.id.replace(/[^\w.-]+/g, "-")}.json`);
  URL.revokeObjectURL(url);
}

/** A Browse entry among a toolbar's other actions, named for what it does there. */
export const browseRow = (item: MenuItem): MenuItem => ({
  ...item,
  label: `Browse ${item.label}`,
  description: undefined,
  section: undefined,
});

/**
 * Import Record…: a file Download saved, opened as a new record to check before Create, or a whole
 * kind's as Export saves it.
 */
export function useImportRecord(kind: string): MenuItem {
  const read = useMutation(() => ({
    mutationFn: async (file: File) => {
      const records = await readRecords(file, kind);
      if (!Array.isArray(records)) return records;
      await importRecords(kind, records);
    },
    onSuccess: (e?: LibraryEntry) =>
      e &&
      openEditor({
        entry: { ...blank(kind, e), id: e.id, name: e.name },
        isNew: true,
        imported: true,
      }),
  }));
  return {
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
}

/** A kind's own rows for its records' menu, each put in its section's place. */
type KindRows = {
  /** Its settings, which lead. */
  settings?: MenuItem[];
  /** What it does, beside Edit and Use in Composer. */
  actions?: MenuItem[];
  /** Where it leads, beside Versions…. */
  places?: MenuItem[];
  /** A section of its own above Delete, which its red rows join. */
  own?: MenuItem[];
  /** Use in Composer, for a model. */
  use?: () => void;
};

/**
 * Every record's menu, each section A–Z: any settings; what it does, Edit and Use in Composer among it;
 * where it leads; copying and exporting; the kind's own; then Delete.
 */
export function useRecordMenu() {
  const navigate = useNavigate();
  const remove = useDeleteItem();
  const save = useSaveItem();
  const mark = useMarkReviewed();
  const inComposer = useLoraInComposer();
  return (
    e: LibraryEntry,
    { settings = [], actions = [], places = [], own = [], use }: KindRows = {},
  ): MenuItem[] => {
    const words = e.kind === "loras" ? wordsOf(dataOf(e)) : [];
    const does = [...actions];
    const leads = [...places];
    const exports: MenuItem[] = [
      copyMenu(
        [
          { label: "ID", icon: <Icon of={Copy} />, onSelect: () => void copy(e.id) },
          ...(words.length
            ? [
                {
                  label: "Trigger Words",
                  icon: <Icon of={TextQuote} />,
                  onSelect: () => void copy(words.join(", ")),
                },
              ]
            : []),
        ],
        <Icon of={Copy} />,
      ),
      { label: "Download", icon: <Icon of={Download} />, onSelect: () => exportEntry(e) },
    ];
    if (!["loras", "models"].includes(e.kind))
      exports.push({
        label: "Duplicate…",
        icon: <Icon of={CopyPlus} />,
        onSelect: () => {
          // The first of id-copy, id-copy-2 and so on that no record has.
          const taken = loadedIds(e.kind as LibraryKind);
          let id = `${e.id}-copy`;
          for (let n = 2; taken.has(id); n++) id = `${e.id}-copy-${n}`;
          openEditor({ entry: { ...blank(e.kind, e), id }, isNew: true });
        },
      });
    if (e.version && waiting(e))
      does.push({
        label: "Mark Reviewed",
        icon: <Icon of={BadgeCheck} />,
        onSelect: () => void mark.mutate(e).catch(() => {}),
      });
    if (e.version > 1)
      leads.push({
        label: "Versions…",
        icon: <Icon of={History} />,
        onSelect: () => openEditor({ entry: e, versions: true }),
      });
    const compose = usable(e)
      ? () => {
          inComposer(e);
          navigate("/create");
        }
      : use;
    does.push({
      label: "Edit",
      icon: <Icon of={Pencil} />,
      onSelect: () => openEditor({ entry: e }),
    });
    if (compose)
      does.push({
        // An administrator tries a record no one has reviewed before choosers offer it; they
        // offer LoRAs regardless.
        label: unreviewed(e) && e.kind !== "loras" ? "Try" : "Use in Composer",
        slot: "Use in Composer",
        description: ABOUT.inComposer,
        icon: <Icon of={WandSparkles} />,
        onSelect: compose,
      });
    return [
      ...settings,
      ...(settings.length ? group(menuSection(does)) : menuSection(does)),
      ...group(byLabel(leads)),
      ...group(byLabel(exports)),
      ...group(own.filter((item) => !item.danger)),
      // The kind's destructive actions join Delete in one last group.
      ...group([
        ...own.filter((item) => item.danger).map((item) => ({ ...item, divider: false })),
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
            void remove.mutate(e).then(
              () => undoable(`Deleted ${e.name}`, () => save.mutate({ ...e, version: 0 })),
              () => {},
            );
          },
        },
      ]),
    ];
  };
}
