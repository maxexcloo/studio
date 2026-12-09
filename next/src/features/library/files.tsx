import { Plus } from "lucide";
import { createSignal, For, Show } from "solid-js";
import type { AgentFile } from "studio-web/types";

import { bytes, dayLabel } from "../../lib/format";
import { useDeleteFile, useDownload, useFiles } from "../../queries/library";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { DownloadRow } from "./downloads";
import { Heading, RecordRow, Rows, Toolbar } from "./parts";

const FOLDERS: Record<string, string> = {
  diffusion_models: "Models",
  library: "Library Imports",
  loras: "LoRAs",
};

/** Files: what studio-agent keeps on Radiance's disks, its downloads and the space left. */
export function Files() {
  const [q, setQ] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [deleting, setDeleting] = createSignal<AgentFile>();
  const files = useFiles();
  const remove = useDeleteFile();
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
      <For each={["diffusion_models", "loras"]}>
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
                    menu={[{ label: "Delete…", danger: true, onSelect: () => setDeleting(f) }]}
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
