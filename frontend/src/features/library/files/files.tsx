import {
  ArrowUpRight,
  HardDrive,
  Pencil,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide";
import { createMemo, createSignal, createUniqueId, For, Show, untrack } from "solid-js";

import type { AgentDisk, AgentFile, LibraryListedFile } from "../../../api/types.gen";
import { openEditor } from "../../../app/openers/record-editor";
import { kept } from "../../../lib/history/entry";
import { matches } from "../../../lib/lists/search";
import { collate } from "../../../lib/lists/sort";
import { persisted } from "../../../lib/saved/persisted";
import { useRevealed } from "../../../lib/screen/reveal";
import { count, bytes, dayLabel } from "../../../lib/values/format";
import { useFiles, useLibraryItems, useMoveFile } from "../../../queries/library/library";
import {
  KINDS,
  useDistinctFamilyName,
  useFamilyName,
  useModelNameOrId,
} from "../../../queries/models/models";
import { ShowMenu, Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { TextField } from "../../../ui/fields/text-field";
import { FacetChips } from "../../../ui/filters/active-filters";
import { type FilterFacet, FilterFacets } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { Meter } from "../../../ui/marks/progress";
import type { MenuItem } from "../../../ui/menus/menu";
import { byLabel } from "../../../ui/menus/menu-items";
import { SortMenu, type SortChoice } from "../../../ui/menus/sort-menu";
import { toast } from "../../../ui/notices/toast";
import { Group, RecordRow } from "../../../ui/rows/group";
import { Stats } from "../../../ui/rows/stat-table";
import { FOLDERS } from "../../activity/transfers";
import { ABOUT } from "../../items/menus/about";
import { BulkButton, selectable, SelectButton, Selected, useSelection } from "../list/selection";
import { blank } from "../record/editor";
import { AddFile } from "./downloads";
import { FleetDialog, type FleetEdit } from "./fleet";
import { useFleet } from "./fleet-queries";
import { useDeleteFile, useRenameFile, useVerifyFile } from "./queries";
import { diskOf } from "./source-search";

const DIRS = Object.keys(FOLDERS);
const NO_FILTERS = { disk: "", family: "", status: "", type: "" };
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
  const move = useMoveFile();
  // Models may be spread over several disks, each named by its folder.
  const modelDirs = () => files.data?.modelDirs ?? [];
  const spread = () => modelDirs().length > 1;
  const fleet = useFleet();
  const verify = useVerifyFile();
  const [adding, setAdding] = createSignal(false);
  const [added, setAdded] = createSignal(0);
  const [renaming, setRenaming] = createSignal<AgentFile>();
  const [fleetEdit, setFleetEdit] = createSignal<FleetEdit>();
  // Each dialog keeps what it showed while it closes.
  const renamed = createMemo((prev?: AgentFile) => renaming() ?? prev);
  const fleetEdited = createMemo((prev?: FleetEdit) => fleetEdit() ?? prev);
  const familyName = useFamilyName(),
    distinctName = useDistinctFamilyName();
  const modelName = useModelNameOrId();
  // The checksum is compared with the one the file's source published, where its metadata holds it.
  const check = (f: AgentFile) =>
    void verify
      .mutate({ directory: f.directory, modelDir: f.modelDir, name: f.name })
      .then(({ sha256 }) => {
        const published = (f.metadata as { sha256?: string } | undefined)?.sha256;
        if (!published) toast(`${f.name}: SHA-256 ${sha256}`);
        else if (published === sha256) toast.success(`${f.name} matches its source.`);
        else toast.error(`${f.name} doesn't match its source; download it again.`);
      });
  const verifying = (f: AgentFile) =>
    verify.isPending &&
    verify.variables?.name === f.name &&
    verify.variables.modelDir === f.modelDir;
  // The fleet entry that loads a model file, which Add to Radiance would repeat.
  const entryOf = (f: LibraryListedFile) =>
    f.directory === "models" && !f.orphaned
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
          (!filters().disk || f.modelDir === filters().disk) &&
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
  const reset = () => setFilters(NO_FILTERS);
  const facets = (): FilterFacet[] =>
    (
      [
        { key: "disk", title: "Disk", options: choices((f) => f.modelDir) },
        { key: "family", title: "Family", options: choices((f) => f.family, distinctName) },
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
  const keyOf = (f: LibraryListedFile) => `${f.modelDir ?? f.directory}/${f.name}`;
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
          void remove
            .mutate({ directory: f.directory, modelDir: f.modelDir, name: f.name })
            .catch(() => {});
        selection.exit();
      },
    });
  };
  // Disks holding models are told apart by those folders, the rest by what they hold.
  const diskName = (d: AgentDisk) =>
    (d.directories ?? [])
      .flatMap((dir) =>
        dir === "models" && spread() ? (d.modelDirs ?? []) : (FOLDERS[dir] ?? dir),
      )
      .join(" & ");
  const menuOf = (f: LibraryListedFile): MenuItem[] => [
    ...byLabel<MenuItem>([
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
              description: ABOUT.editRadiance,
              icon: <Icon of={SlidersHorizontal} />,
              onSelect: () => setFleetEdit({ version: fleet()!.version, entry: entryOf(f)! }),
            },
          ]
        : []),
      // A file in a folder of Radiance's own stays there.
      ...(f.directory === "models" && fleet() && !f.name.includes("/")
        ? modelDirs()
            .filter((dir) => dir !== f.modelDir)
            .map((dir) => ({
              label: `Move to ${dir}`,
              description: `${bytes(diskOf(files.data, "models", dir)?.free ?? 0)} free.`,
              icon: <Icon of={HardDrive} />,
              onSelect: () =>
                void move
                  .mutate({ name: f.name, from: f.modelDir, to: dir })
                  .then(() => toast(`Moving ${f.name}`))
                  .catch(() => {}),
            }))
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
    ]),
    {
      label: "Delete",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      onSelect: () => setDeleting(f),
    },
  ];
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
        count={all().length ? count(all().length, "File") : undefined}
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
          <FilterPopup active={active()} disabled={!facets().length && !active()} onReset={reset}>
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
      <FacetChips facets={facets()} onReset={reset} />
      <Show when={files.data && !DIRS.some((dir) => shown(dir).length)}>
        <Empty>{q().trim() || folder() || active() ? "No Matches" : "No Files"}</Empty>
      </Show>
      <For each={revealed.groups()}>
        {(dir) => (
          <Show when={shown(dir).length}>
            <Group
              collapsible
              title={FOLDERS[dir]}
              note={bytes(shown(dir).reduce((n, f) => n + f.size, 0))}
            >
              <For each={revealed.rows(dir)}>
                {(f) => (
                  <RecordRow
                    name={f.name}
                    flags={[
                      f.orphaned && "Orphaned",
                      f.directory === "models" && !!fleet() && !f.orphaned && "In Radiance",
                    ]}
                    meta={recordOf(f)?.name}
                    facts={
                      <Stats
                        layout="row"
                        stats={[
                          ["Size", bytes(f.size)],
                          ["Family", f.family ? familyName(f.family) : undefined],
                          ["Folder", spread() ? f.modelDir : undefined],
                          ["Updated", dayLabel(f.modified)],
                        ]}
                      />
                    }
                    menu={menuOf(f)}
                    {...selectable(
                      selection,
                      keyOf(f),
                      recordOf(f) && (() => openEditor({ entry: recordOf(f)! })),
                    )}
                  />
                )}
              </For>
            </Group>
          </Show>
        )}
      </For>
      {/* The space left stays at the foot as the list scrolls; a selection's bar takes its place. */}
      <Show when={files.data?.disks?.length && !selection.selecting()}>
        <div
          role="region"
          aria-label="Disk"
          class="sticky bottom-0 z-(--layer-raised) mt-auto -mb-(--safe-bottom) space-y-2 bg-background pt-3 md:-bottom-(--safe-bottom) pb-[max(--spacing(3),env(safe-area-inset-bottom))] md:bg-overlay"
        >
          <For each={files.data?.disks}>
            {(d) => (
              <div class="flex items-center gap-3 text-xs text-muted">
                {/* One disk needs no name; several are named by the folders each holds. */}
                <Show when={files.data!.disks!.length > 1}>
                  <span class="w-28 shrink-0 truncate sm:w-44" title={diskName(d)}>
                    {diskName(d)}
                  </span>
                </Show>
                <div class="min-w-0 flex-1">
                  <Meter label="Disk Used" value={d.total - d.free} max={d.total} />
                </div>
                <span class="shrink-0 tabular-nums">
                  {bytes(d.free)} free of {bytes(d.total)}
                </span>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Selected selection={selection} total={all().length}>
        <BulkButton danger onClick={deleteSelected}>
          Delete
        </BulkButton>
      </Selected>
      <Confirm
        open={!!deleting()}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title="Delete File"
        action="Delete"
        danger
        onConfirm={() =>
          remove.mutate({
            directory: deleting()!.directory,
            modelDir: deleting()!.modelDir,
            name: deleting()!.name,
          })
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
      onOpenChange={(open) => !open && props.onClose()}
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
            .mutate({
              directory: props.file.directory,
              modelDir: props.file.modelDir,
              name: props.file.name,
              to: name().trim(),
            })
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
