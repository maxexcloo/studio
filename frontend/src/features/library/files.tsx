import { Plus } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import type { AgentFile, LibraryListedFile } from "../../api/types.gen";
import { bytes, dayLabel } from "../../lib/format";
import { useRevealed } from "../../lib/reveal";
import { useFleet, useRenameFile, useVerifyFile } from "../../queries/fleet";
import { useDeleteFile, useFiles } from "../../queries/library";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import { AddFile, DownloadRow, FOLDERS } from "./downloads";
import { FleetDialog, type FleetEdit } from "./fleet";
import { Toolbar } from "./parts";

const DIRS = Object.keys(FOLDERS);

/** Files: what studio-agent keeps on Radiance's disks, its downloads and the space left. */
export function Files() {
  const [q, setQ] = createSignal("");
  const [deleting, setDeleting] = createSignal<LibraryListedFile>();
  const files = useFiles();
  const remove = useDeleteFile();
  const fleet = useFleet();
  const verify = useVerifyFile();
  const [adding, setAdding] = createSignal(false);
  const [renaming, setRenaming] = createSignal<AgentFile>();
  const [fleetEdit, setFleetEdit] = createSignal<FleetEdit>();
  const check = (f: AgentFile) =>
    void verify
      .mutate({ directory: f.directory, name: f.name })
      .then(({ sha256 }) => toast(`${f.name}: SHA-256 ${sha256}`));
  // The fleet entry that loads a model file, which Add to Radiance would repeat.
  const entryOf = (f: AgentFile) =>
    f.directory === "models"
      ? fleet()?.models?.find((e) => e.model === f.path || e.model?.endsWith(`/${f.name}`))
      : undefined;
  const shown = (dir: string) =>
    (files.data?.files ?? []).filter(
      (f) => f.directory === dir && f.name.toLowerCase().includes(q().trim().toLowerCase()),
    );
  // A long list mounts a screenful a frame, so opening Files is no long task.
  const revealed = useRevealed(() => DIRS.filter((dir) => shown(dir).length), shown);
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Files"
        action={
          <Button variant="secondary" onClick={() => setAdding(true)}>
            <Icon of={Plus} />
            New File
          </Button>
        }
      />
      <Group title="Disks">
        <For each={files.data?.disks}>
          {(d) => (
            <div class="space-y-1.5 py-3">
              <div class="flex justify-between gap-3 text-sm">
                <span class="font-mono">
                  {(files.data?.disks?.length ?? 0) > 1 ? d.directory : ""}
                </span>
                <span class="text-muted tabular-nums">
                  {bytes(d.free)} free of {bytes(d.total)}
                </span>
              </div>
              <div class="h-1.5 overflow-hidden rounded-full bg-default">
                <div
                  class="h-full origin-left rounded-full bg-foreground/70"
                  style={{ transform: `scaleX(${1 - d.free / d.total})` }}
                />
              </div>
            </div>
          )}
        </For>
      </Group>
      <Show when={files.data?.downloads?.length}>
        <Group title="Downloading / Importing">
          <For each={files.data?.downloads}>{(d) => <DownloadRow download={d} />}</For>
        </Group>
      </Show>
      <Show when={files.data && !DIRS.some((dir) => shown(dir).length)}>
        <Empty>{q().trim() ? "No files match." : "No files yet."}</Empty>
      </Show>
      <For each={revealed.groups()}>
        {(dir) => (
          <Show when={shown(dir).length}>
            <Group title={`${FOLDERS[dir]} · ${bytes(shown(dir).reduce((n, f) => n + f.size, 0))}`}>
              <For each={revealed.rows(dir)}>
                {(f) => (
                  <RecordRow
                    name={f.name}
                    flags={[
                      f.orphaned && "Orphaned",
                      f.directory === "models" && !!fleet() && !f.orphaned && "In Radiance",
                    ]}
                    meta={`${bytes(f.size)} · ${f.family ?? "Unknown family"} · ${dayLabel(f.modified)}`}
                    menu={[
                      ...(f.directory === "models" && fleet() && f.orphaned
                        ? [
                            {
                              label: "Add to Radiance…",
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
                              onSelect: () =>
                                setFleetEdit({ version: fleet()!.version, entry: entryOf(f)! }),
                            },
                          ]
                        : []),
                      { label: "Rename…", onSelect: () => setRenaming(f) },
                      { label: "Verify", onSelect: () => check(f) },
                      {
                        label: "Delete",
                        danger: true,
                        divider: true,
                        onSelect: () => setDeleting(f),
                      },
                    ]}
                  />
                )}
              </For>
            </Group>
          </Show>
        )}
      </For>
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
      <Show when={adding()}>
        <AddFile onClose={() => setAdding(false)} />
      </Show>
      <Show when={renaming()} keyed>
        {(f) => <Rename file={f} onClose={() => setRenaming(undefined)} />}
      </Show>
      <Show when={fleetEdit()} keyed>
        {(edit) => <FleetDialog edit={edit} onClose={() => setFleetEdit(undefined)} />}
      </Show>
    </>
  );
}

function Rename(props: { file: AgentFile; onClose: () => void }) {
  const rename = useRenameFile();
  const [name, setName] = createSignal(untrack(() => props.file.name));
  const [error, setError] = createSignal("");
  const changed = () => name().trim() && name().trim() !== props.file.name;
  return (
    <Modal open onOpenChange={() => props.onClose()} title="File Name" size="sm">
      <form
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void rename
            .mutate({ directory: props.file.directory, name: props.file.name, to: name().trim() })
            .then(props.onClose, (err: Error) => setError(err.message));
        }}
      >
        <TextField label="File Name" value={name()} onChange={setName} />
        <p class={["text-xs", error() ? "text-danger" : "text-muted"]}>
          {error() ||
            (props.file.directory === "loras"
              ? "LoRAs can go one folder deep, as folder/name."
              : "")}
        </p>
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" disabled={!changed() || rename.isPending}>
            Rename
          </Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}
