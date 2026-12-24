import { ArrowUpRight, Pencil, Plus, ShieldCheck, SlidersHorizontal, Trash2 } from "lucide";
import { createMemo, createSignal, createUniqueId, For, Show, untrack } from "solid-js";

import type { AgentFile, LibraryListedFile } from "../../api/types.gen";
import { kept } from "../../lib/entry";
import { count, bytes, dayLabel } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { useRevealed } from "../../lib/reveal";
import { matches } from "../../lib/search";
import { collate } from "../../lib/sort";
import { useFleet, useRenameFile, useVerifyFile } from "../../queries/fleet";
import { useDeleteFile, useFiles, useLibraryItems } from "../../queries/library";
import { KINDS, useFamilyName, useModelNameOrId } from "../../queries/models";
import { FacetChips } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { confirmAction } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { type FilterFacet, FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { Meter } from "../../ui/progress";
import { ShowMenu } from "../../ui/show-menu";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { Toolbar } from "../../ui/toolbar";
import { FOLDERS } from "../activity/transfers";
import { AddFile } from "./downloads";
import { blank, openEditor } from "./editor";
import { FleetDialog, type FleetEdit } from "./fleet";
import { BulkButton, selectable, SelectButton, Selected, useSelection } from "./selection";

const DIRS = Object.keys(FOLDERS);
const NO_FILTERS = { family: "", status: "", type: "" };
type FileFilters = typeof NO_FILTERS;
type Sort = "name" | "size" | "updated";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "size", label: "Size", order: ["Largest First", "Smallest First"] }],
  [{ value: "updated", label: "Updated", order: ["Recently Updated", "Least Recently Updated"] }],
];
const [sorting, setSorting] = persisted("library-files-sort", {
  by: "name" as Sort,
  descending: false,
});

/** Files: what studio-agent keeps on Radiance's disks and the space left; Activity follows downloads. */
export function Files() {
  const [q, setQ] = kept("files:q", "");
  const [folder, setFolder] = kept("files:folder", "");
  const [filters, setFilters] = kept<FileFilters>("files:filters", NO_FILTERS);
  const [deleting, setDeleting] = createSignal<LibraryListedFile>();
  const files = useFiles();
  const remove = useDeleteFile();
  const fleet = useFleet();
  const verify = useVerifyFile();
  const [adding, setAdding] = createSignal(false);
  const [added, setAdded] = createSignal(0);
  const [renaming, setRenaming] = createSignal<AgentFile>();
  const [fleetEdit, setFleetEdit] = createSignal<FleetEdit>();
  // Each dialog keeps what it showed while it closes.
  const renamed = createMemo((prev?: AgentFile) => renaming() ?? prev);
  const fleetEdited = createMemo((prev?: FleetEdit) => fleetEdit() ?? prev);
  const familyName = useFamilyName();
  const modelName = useModelNameOrId();
  // The checksum is compared with the one the file's source published, where its metadata holds it.
  const check = (f: AgentFile) =>
    void verify.mutate({ directory: f.directory, name: f.name }).then(({ sha256 }) => {
      const published = (f.metadata as { sha256?: string } | undefined)?.sha256;
      if (!published) toast(`${f.name}: SHA-256 ${sha256}`);
      else if (published === sha256) toast.success(`${f.name} matches its source.`);
      else toast.error(`${f.name} doesn't match its source; download it again.`);
    });
  const verifying = (f: AgentFile) => verify.isPending && verify.variables?.name === f.name;
  // The fleet entry that loads a model file, which Add to Radiance would repeat.
  const entryOf = (f: AgentFile) =>
    f.directory === "models"
      ? fleet()?.models?.find((e) => e.model === f.path || e.model?.endsWith(`/${f.name}`))
      : undefined;
  const loras = useLibraryItems(() => "loras");
  const models = useLibraryItems(() => "models");
  // The Library's record of the LoRA or model a file holds, once its list has loaded; a model
  // Radiance serves without one opens a new one.
  const recordOf = (f: LibraryListedFile) => {
    const list = f.directory === "loras" ? loras : models;
    if (!f.item || !list.isSuccess || list.hasNextPage) return undefined;
    const saved = list.data.find((e) => e.id === f.item);
    if (saved || f.directory === "loras") return saved;
    const name = modelName(f.item);
    return { ...blank("models"), id: f.item, name, data: { kind: f.type ?? "image" } };
  };
  const statusOf = (f: LibraryListedFile) =>
    f.orphaned ? "orphaned" : f.directory === "models" && fleet() ? "radiance" : "";
  // Size and Updated list the largest and newest first, as the menu offers that direction first;
  // names break ties A–Z either way.
  const order = (by: Sort, sign: number) => (a: LibraryListedFile, b: LibraryListedFile) =>
    sign * (by === "size" ? b.size - a.size : by === "updated" ? b.modified - a.modified : 0) ||
    (by === "name" ? sign : 1) * collate(a.name, b.name);
  // Each folder's files as searched, filtered and sorted.
  const listed = createMemo(() => {
    const rows = (files.data?.files ?? [])
      .filter(
        (f) =>
          matches(f.name, q()) &&
          (!filters().family || f.family === filters().family) &&
          (!filters().status || statusOf(f) === filters().status) &&
          (!filters().type || f.type === filters().type),
      )
      .sort(order(sorting.by, sorting.descending ? -1 : 1));
    const folders: Record<string, LibraryListedFile[]> = {};
    for (const f of rows) (folders[f.directory] ??= []).push(f);
    return folders;
  });
  const shown = (dir: string) => (!folder() || folder() === dir ? (listed()[dir] ?? []) : []);
  // Each filter's choices among the files, A–Z, offered once there are two to tell apart.
  const choices = (value: (f: LibraryListedFile) => string | undefined, label = (v: string) => v) =>
    [...new Set((files.data?.files ?? []).map(value).filter((v) => !!v))]
      .map((v) => ({ value: v!, label: label(v!) }))
      .sort((a, b) => collate(a.label, b.label));
  const facets = (): FilterFacet[] =>
    (
      [
        { key: "family", title: "Family", options: choices((f) => f.family, familyName) },
        {
          key: "status",
          title: "Status",
          options: choices(statusOf, (v) => (v === "orphaned" ? "Orphaned" : "In Radiance")),
        },
        {
          key: "type",
          title: "Type",
          options: choices(
            (f) => f.type,
            (v) => KINDS[v] ?? v,
          ),
        },
      ] as const
    )
      .filter((f) => f.options.length > 1 || filters()[f.key])
      .map((f) => ({
        title: f.title,
        value: filters()[f.key],
        options: f.options,
        onChange: (v: string) => setFilters({ ...filters(), [f.key]: v }),
      }));
  const active = () => Object.values(filters()).filter(Boolean).length;
  const keyOf = (f: LibraryListedFile) => `${f.directory}/${f.name}`;
  const all = () => DIRS.flatMap(shown);
  const selection = useSelection(() => all().map(keyOf));
  const deleteSelected = () => {
    const files = all().filter((f) => selection.has(keyOf(f)));
    confirmAction({
      title: "Delete Files",
      action: "Delete",
      danger: true,
      body:
        files.length === 1
          ? `${files[0]!.name} is deleted from disk.`
          : `${count(files.length, "File")} are deleted from disk.`,
      run: () => {
        for (const f of files)
          void remove.mutate({ directory: f.directory, name: f.name }).catch(() => {});
        selection.exit();
      },
    });
  };
  // A long list mounts a screenful a frame, so opening Files is no long task.
  const revealed = useRevealed(() => DIRS.filter((dir) => shown(dir).length), shown);
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Files"
        start={
          <ShowMenu
            value={folder()}
            options={[
              { value: "", label: "All" },
              ...DIRS.map((value) => ({ value, label: FOLDERS[value]! })),
            ]}
            onChange={setFolder}
          />
        }
        count={count(
          DIRS.reduce((n, dir) => n + shown(dir).length, 0),
          "File",
        )}
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            fallback="name"
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
          />
        }
        select={<SelectButton selection={selection} disabled={!all().length} />}
        filters={
          <FilterPopup active={active()} onReset={() => setFilters(NO_FILTERS)}>
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
        primary={
          <Button
            variant="secondary"
            onClick={() => {
              setAdded((n) => n + 1);
              setAdding(true);
            }}
          >
            <Icon of={Plus} />
            New File
          </Button>
        }
      />
      <FacetChips facets={facets()} />
      {/* One disk needs no name; several are named by the folders each holds. */}
      <Group title={files.data?.disks?.length === 1 ? "Disk" : "Disks"}>
        <For each={files.data?.disks}>
          {(d) => (
            <div class="space-y-1.5 py-3">
              <div class="flex justify-between gap-3 text-sm">
                <span class="min-w-0 truncate">
                  {files.data!.disks!.length > 1
                    ? (d.directories ?? []).map((dir) => FOLDERS[dir] ?? dir).join(" & ")
                    : ""}
                </span>
                <span class="text-muted tabular-nums">
                  {bytes(d.free)} free of {bytes(d.total)}
                </span>
              </div>
              <Meter label="Disk Used" value={d.total - d.free} max={d.total} />
            </div>
          )}
        </For>
      </Group>
      <Show when={files.data && !DIRS.some((dir) => shown(dir).length)}>
        <Empty>{q().trim() || folder() || active() ? "No Matches" : "No Files"}</Empty>
      </Show>
      <For each={revealed.groups()}>
        {(dir) => (
          <Show when={shown(dir).length}>
            <div class="pt-5">
              <Group
                title={`${FOLDERS[dir]} · ${bytes(shown(dir).reduce((n, f) => n + f.size, 0))}`}
              >
                <For each={revealed.rows(dir)}>
                  {(f) => (
                    <RecordRow
                      name={f.name}
                      flags={[
                        f.orphaned && "Orphaned",
                        f.directory === "models" && !!fleet() && !f.orphaned && "In Radiance",
                      ]}
                      meta={[
                        recordOf(f)?.name,
                        bytes(f.size),
                        f.family && familyName(f.family),
                        dayLabel(f.modified),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      menu={[
                        ...(recordOf(f)
                          ? [
                              {
                                label: f.directory === "loras" ? "Open LoRA" : "Open Model",
                                icon: <Icon of={ArrowUpRight} />,
                                onSelect: () => openEditor({ entry: recordOf(f)! }),
                              },
                            ]
                          : []),
                        ...(f.directory === "models" && fleet() && f.orphaned
                          ? [
                              {
                                label: "Add to Radiance…",
                                description: "Serves this file as a model.",
                                icon: <Icon of={Plus} />,
                                onSelect: () =>
                                  setFleetEdit({
                                    version: fleet()!.version,
                                    file: { name: f.name, path: f.path },
                                  }),
                              },
                            ]
                          : []),
                        ...(entryOf(f)
                          ? [
                              {
                                label: "Edit Radiance…",
                                description: "Changes how Radiance loads it.",
                                icon: <Icon of={SlidersHorizontal} />,
                                onSelect: () =>
                                  setFleetEdit({ version: fleet()!.version, entry: entryOf(f)! }),
                              },
                            ]
                          : []),
                        {
                          label: "Rename…",
                          icon: <Icon of={Pencil} />,
                          onSelect: () => setRenaming(f),
                        },
                        {
                          label: "Verify",
                          description: "Checks it against its source.",
                          icon: <Icon of={ShieldCheck} />,
                          disabled: verifying(f),
                          onSelect: () => check(f),
                        },
                        {
                          label: "Delete",
                          icon: <Icon of={Trash2} />,
                          danger: true,
                          divider: true,
                          onSelect: () => setDeleting(f),
                        },
                      ]}
                      {...selectable(
                        selection,
                        keyOf(f),
                        recordOf(f) && (() => openEditor({ entry: recordOf(f)! })),
                      )}
                    />
                  )}
                </For>
              </Group>
            </div>
          </Show>
        )}
      </For>
      <Selected selection={selection} total={all().length}>
        <BulkButton danger onClick={deleteSelected}>
          Delete
        </BulkButton>
      </Selected>
      <Confirm
        open={!!deleting()}
        onOpenChange={() => setDeleting(undefined)}
        title="Delete File"
        action="Delete"
        danger
        onConfirm={() =>
          remove.mutate({ directory: deleting()!.directory, name: deleting()!.name })
        }
      >
        <p>
          {deleting()?.orphaned
            ? `${deleting()?.name} is deleted from disk. No Radiance model uses it.`
            : `${deleting()?.name} is deleted from disk. Radiance can't use it until it's downloaded again.`}
        </p>
      </Confirm>
      {/* Each opening starts afresh; it stays mounted while closing. */}
      <Show when={added()} keyed>
        {(_run) => <AddFile open={adding()} onClose={() => setAdding(false)} />}
      </Show>
      <Show when={renamed()} keyed>
        {(f) => <Rename open={!!renaming()} file={f} onClose={() => setRenaming(undefined)} />}
      </Show>
      <Show when={fleetEdited()} keyed>
        {(edit) => (
          <FleetDialog open={!!fleetEdit()} edit={edit} onClose={() => setFleetEdit(undefined)} />
        )}
      </Show>
    </>
  );
}

function Rename(props: { open: boolean; file: AgentFile; onClose: () => void }) {
  const rename = useRenameFile();
  const [name, setName] = createSignal(untrack(() => props.file.name));
  const [error, setError] = createSignal("");
  const changed = () => name().trim() && name().trim() !== props.file.name;
  const form = createUniqueId();
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onClose()}
      title="File Name"
      size="sm"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!changed() || rename.isPending}>
            Rename
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void rename
            .mutate({ directory: props.file.directory, name: props.file.name, to: name().trim() })
            .then(props.onClose, (err: Error) => setError(err.message));
        }}
      >
        <TextField
          label="File Name"
          hideLabel
          placeholder={props.file.directory === "loras" ? "name or folder/name" : undefined}
          value={name()}
          onChange={setName}
          error={error()}
        />
      </form>
    </Modal>
  );
}
