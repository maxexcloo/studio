import { Plus } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";
import { toast } from "solid-sonner";
import type { AgentFile } from "studio-web/types";

import { bytes, dayLabel } from "../../lib/format";
import { useFleet, useRenameFile, useVerifyFile } from "../../queries/fleet";
import { useDeleteFile, useDownload, useFiles } from "../../queries/library";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { DownloadRow } from "./downloads";
import { FleetDialog, type FleetEdit } from "./fleet";
import { Heading, RecordRow, Rows, Toolbar } from "./parts";

const FOLDERS: Record<string, string> = { loras: "LoRAs", models: "Models" };

/** Files: what studio-agent keeps on Radiance's disks, its downloads and the space left. */
export function Files() {
  const [q, setQ] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [deleting, setDeleting] = createSignal<AgentFile>();
  const files = useFiles();
  const remove = useDeleteFile();
  const fleet = useFleet();
  const verify = useVerifyFile();
  const [renaming, setRenaming] = createSignal<AgentFile>();
  const [fleetEdit, setFleetEdit] = createSignal<FleetEdit>();
  const check = (f: AgentFile) =>
    void verify.mutate(f).then(({ sha256 }) => toast(`${f.name}: SHA-256 ${sha256}`));
  const shown = (dir: string) =>
    (files.data?.files ?? []).filter(
      (f) => f.directory === dir && f.name.includes(q().toLowerCase()),
    );
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="files">
        <Button variant="secondary" onClick={() => setAdding(true)}>
          <Icon of={Plus} class="size-4" />
          Add File…
        </Button>
      </Toolbar>
      <Heading>Disks</Heading>
      <Rows>
        <For each={files.data?.disks}>
          {(d) => (
            <div class="space-y-1.5 py-3">
              <div class="flex justify-between gap-3 text-sm">
                <span class="font-mono">{d.directory}</span>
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
      </Rows>
      <Show when={files.data?.downloads?.length}>
        <Heading>Downloading / Importing</Heading>
        <Rows>
          <For each={files.data?.downloads}>{(d) => <DownloadRow download={d} />}</For>
        </Rows>
      </Show>
      <For each={["models", "loras"]}>
        {(dir) => (
          <Show when={shown(dir).length}>
            <Heading>
              {FOLDERS[dir]} · {bytes(shown(dir).reduce((n, f) => n + f.size, 0))}
            </Heading>
            <Rows>
              <For each={shown(dir)}>
                {(f) => (
                  <RecordRow
                    name={f.name}
                    meta={`${bytes(f.size)} · ${f.family ?? "Unknown family"} · ${dayLabel(f.modified)}`}
                    menu={[
                      ...(f.directory === "models" && fleet.data
                        ? [
                            {
                              label: "Add to Radiance…",
                              onSelect: () =>
                                setFleetEdit({
                                  version: fleet.data!.version,
                                  file: { name: f.name, path: f.path },
                                }),
                            },
                          ]
                        : []),
                      { label: "Rename…", onSelect: () => setRenaming(f) },
                      { label: "Verify", onSelect: () => check(f) },
                      {
                        label: "Delete…",
                        danger: true,
                        divider: true,
                        onSelect: () => setDeleting(f),
                      },
                    ]}
                  />
                )}
              </For>
            </Rows>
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
          {deleting()?.name} goes from the disk. Radiance can't use it until it's downloaded again.
        </p>
      </Confirm>
      <Show when={renaming()} keyed>
        {(f) => <Rename file={f} onClose={() => setRenaming(undefined)} />}
      </Show>
      <Show when={fleetEdit()} keyed>
        {(edit) => <FleetDialog edit={edit} onClose={() => setFleetEdit(undefined)} />}
      </Show>
      <Show when={adding()}>
        <AddFile onClose={() => setAdding(false)} />
      </Show>
    </>
  );
}

function AddFile(props: { onClose: () => void }) {
  const download = useDownload();
  const [url, setUrl] = createSignal("");
  const [folder, setFolder] = createSignal("LoRAs");
  const [name, setName] = createSignal("");
  const dir = () => Object.keys(FOLDERS).find((k) => FOLDERS[k] === folder())!;
  const valid = () => /^https?:\/\/\S+$/.test(url());
  return (
    <Modal
      open
      onOpenChange={() => props.onClose()}
      title="Add File"
      class="w-[min(28rem,calc(100vw-2rem))]"
    >
      <form
        class="space-y-4 px-6 pb-5"
        onSubmit={(e) => {
          e.preventDefault();
          download.mutate({ url: url(), directory: dir(), name: name() || undefined });
          props.onClose();
        }}
      >
        <TextField
          label="Link"
          placeholder="https://civitai.com/api/download/…"
          value={url()}
          onChange={setUrl}
        />
        <div class="space-y-1.5">
          <p class="label">Folder</p>
          <Select
            label="Folder"
            value={folder()}
            options={["Models", "LoRAs"]}
            onChange={setFolder}
          />
        </div>
        <TextField label="Name" placeholder="From the link" value={name()} onChange={setName} />
        <div class="flex justify-end gap-2">
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid()}>
            Download
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Rename(props: { file: AgentFile; onClose: () => void }) {
  const rename = useRenameFile();
  const [name, setName] = createSignal(untrack(() => props.file.name));
  const [error, setError] = createSignal("");
  const changed = () => name().trim() && name().trim() !== props.file.name;
  return (
    <Modal
      open
      onOpenChange={() => props.onClose()}
      title="File Name"
      class="w-[min(26rem,calc(100vw-2rem))]"
    >
      <form
        class="space-y-4 px-6 pb-5"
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
              ? "A LoRA may sit in one folder, as folder/name."
              : "")}
        </p>
        <div class="flex justify-end gap-2">
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" disabled={!changed() || rename.isPending}>
            Rename
          </Button>
        </div>
      </form>
    </Modal>
  );
}
