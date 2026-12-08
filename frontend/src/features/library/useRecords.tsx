import { Menu } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { copyText } from "../../ui/clipboard";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import {
  type Data,
  type LibraryEntry,
  type LibraryProposal,
  copyId,
  downloadEntry,
  useDeleteEntry,
} from "./entries";
import { type Editing, type KindSpec, RecordEditor } from "./RecordEditor";
import { VersionsDialog } from "./Versions";

/** A table row: a saved record, or a draft of a new one, with any pending draft of it. */
export type Row = { entry: LibraryEntry; draft?: LibraryProposal; saved: boolean };

/** Saved records with their pending drafts, and the drafts of records not saved yet. */
export function withDrafts(entries: LibraryEntry[], drafts: LibraryProposal[]): Row[] {
  const byId = new Map(drafts.map((draft) => [draft.entry.id, draft]));
  const rows: Row[] = entries.map((entry) => ({ entry, draft: byId.get(entry.id), saved: true }));
  const saved = new Set(entries.map(({ id }) => id));
  for (const draft of drafts)
    if (!saved.has(draft.entry.id))
      rows.push({ entry: { ...draft.entry, version: 0 }, draft, saved: false });
  return rows;
}

const blank = (kind: string, data: Data = {}): LibraryEntry => ({
  data,
  description: "",
  id: "",
  kind,
  name: "",
  uncensored: false,
  version: 0,
});

/**
 * The editor, Versions and Delete dialogs of one kind's records, and each row's menu: Edit, any
 * `more` actions, Copy ID, Download, Duplicate…, Versions…, then Delete.
 */
export function useRecords(
  spec: KindSpec,
  {
    canEdit,
    ids,
    duplicate = true,
    details = true,
  }: {
    canEdit: boolean;
    ids: string[];
    duplicate?: boolean;
    /** Copy ID and Download, for records people refer to by ID. */
    details?: boolean;
  },
) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [versions, setVersions] = useState<LibraryEntry | null>(null);
  const [deleting, setDeleting] = useState<LibraryEntry | null>(null);
  const remove = useDeleteEntry();
  const noun = spec.noun;
  const open = ({ entry, draft, saved }: Row) =>
    setEditing(
      saved
        ? { entry, ...(draft && { draft, start: draft.entry }) }
        : { draft, entry: { ...entry, version: 0 }, start: entry },
    );
  const create = (entry: Partial<LibraryEntry> = {}) =>
    setEditing({ entry: { ...blank(spec.kind, spec.initial), ...entry, version: 0 } });
  /** A record's ⋯: `use` (its usual action) first, then Edit, the kind's `more`, and Delete last. */
  const menu = (row: Row, more?: ReactNode, use?: ReactNode) => {
    const { entry, saved } = row;
    return (
      <>
        {use}
        <Menu.Item leftSection={<icons.edit size={16} />} onClick={() => open(row)}>
          {canEdit ? "Edit" : "Show"}
        </Menu.Item>
        {more}
        {details && (
          <Menu.Item
            leftSection={<icons.copy size={16} />}
            onClick={() => void copyText(entry.id, `${noun} ID`)}
          >
            Copy ID
          </Menu.Item>
        )}
        {saved && details && (
          <Menu.Item
            leftSection={<icons.download size={16} />}
            onClick={() => downloadEntry(entry)}
          >
            Download
          </Menu.Item>
        )}
        {saved && canEdit && duplicate && (
          <Menu.Item
            leftSection={<icons.duplicate size={16} />}
            onClick={() =>
              create({
                ...entry,
                id: copyId(entry.id, new Set(ids)),
                name: `${entry.name || entry.id} Copy`,
              })
            }
          >
            Duplicate…
          </Menu.Item>
        )}
        {saved && entry.version > 1 && (
          <Menu.Item leftSection={<icons.versions size={16} />} onClick={() => setVersions(entry)}>
            Versions…
          </Menu.Item>
        )}
        {saved && canEdit && (
          <>
            <Menu.Divider />
            <Menu.Item
              color="red"
              leftSection={<icons.delete size={16} />}
              onClick={() => {
                remove.reset();
                setDeleting(entry);
              }}
            >
              Delete
            </Menu.Item>
          </>
        )}
      </>
    );
  };
  const dialogs = (
    <>
      {editing && (
        <RecordEditor
          key={`${editing.entry.id}:${editing.entry.version}:${editing.restored ?? ""}`}
          editing={editing}
          spec={spec}
          existingIds={ids}
          canEdit={canEdit}
          close={() => setEditing(null)}
        />
      )}
      {versions && (
        <VersionsDialog
          entry={versions}
          close={() => setVersions(null)}
          onRestore={(version) =>
            setEditing({ entry: versions, restored: version.version, start: version })
          }
        />
      )}
      <ConfirmDialog
        opened={Boolean(deleting)}
        title={`Delete ${noun}`}
        action="Delete"
        pending={remove.isPending}
        error={remove.error?.message}
        onConfirm={() =>
          deleting && remove.mutate(deleting, { onSuccess: () => setDeleting(null) })
        }
        onClose={() => setDeleting(null)}
      >
        Delete {deleting?.name || deleting?.id}?
      </ConfirmDialog>
    </>
  );
  return { create, dialogs, menu, open };
}
