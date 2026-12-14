import { Plus } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";

import type { AgentDownload } from "../../api/types.gen";
import { bytes } from "../../lib/format";
import { useDownload, useFiles, useStopDownload } from "../../queries/library";
import { isAdmin, useDeployment, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { Progress } from "../../ui/progress";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";

export const FOLDERS: Record<string, string> = { loras: "LoRAs", models: "Models" };

const STATE: Record<string, string> = { done: "Done", failed: "Failed", stopped: "Paused" };

/** Downloads and imports into these directories, above the section's list; nothing when there are none. */
export function Pending(props: { directories: string[] }) {
  const files = useFiles();
  const downloads = () =>
    (files.data?.downloads ?? []).filter((d) => props.directories.includes(d.directory));
  return (
    <Show when={downloads().length}>
      <Group title="Downloading / Importing">
        <For each={downloads()}>{(d) => <DownloadRow download={d} />}</For>
      </Group>
    </Show>
  );
}

export function DownloadRow(props: { download: AgentDownload }) {
  const stop = useStopDownload();
  const retry = useDownload();
  const d = () => props.download;
  const pct = () => Math.round((d().received / (d().total || 1)) * 100);
  const again = () => retry.mutate({ url: d().url, directory: d().directory, name: d().name });
  return (
    <div class="flex min-h-row items-center gap-3 py-2">
      <div class="min-w-0 flex-1 space-y-1.5">
        <div class="flex justify-between gap-2 text-base md:text-sm">
          <span class="truncate">{d().name}</span>
          <span
            class={[
              "shrink-0 tabular-nums",
              d().state === "failed"
                ? "text-danger"
                : d().state === "stopped"
                  ? "text-warning"
                  : "text-muted",
            ]}
          >
            {d().state === "downloading" ? `${pct()}%` : (STATE[d().state] ?? d().state)}
          </span>
        </div>
        <Show when={d().state !== "done"}>
          <Progress value={pct()} label={`Downloading ${d().name}`} />
        </Show>
        <p class="truncate text-xs text-muted">
          {d().error ?? `${bytes(d().received)} of ${bytes(d().total ?? 0)} · ${d().directory}`}
        </p>
      </div>
      <Show
        when={d().state === "downloading"}
        fallback={
          <Show
            when={d().state === "done"}
            fallback={
              <>
                <Button size="sm" variant="secondary" onClick={again}>
                  {d().state === "failed" ? "Retry" : "Resume"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => stop.mutate(d().id)}>
                  {d().state === "failed" ? "Clear" : "Discard"}
                </Button>
              </>
            }
          >
            <Button size="sm" variant="ghost" onClick={() => stop.mutate(d().id)}>
              Clear
            </Button>
          </Show>
        }
      >
        <Button size="sm" variant="secondary" onClick={() => stop.mutate(d().id)}>
          Stop
        </Button>
      </Show>
    </div>
  );
}

/** New File, which downloads a link onto Radiance's disks; for administrators where studio-agent runs. */
export function AddFile(props: { folder: string }) {
  const me = useMe();
  const deployment = useDeployment();
  const [adding, setAdding] = createSignal(false);
  return (
    <Show when={isAdmin(me) && deployment.data?.agent}>
      <Button variant="secondary" onClick={() => setAdding(true)}>
        <Icon of={Plus} />
        New File
      </Button>
      <Show when={adding()}>
        <AddFileDialog folder={props.folder} onClose={() => setAdding(false)} />
      </Show>
    </Show>
  );
}

function AddFileDialog(props: { folder: string; onClose: () => void }) {
  const download = useDownload();
  const [url, setUrl] = createSignal("");
  const [folder, setFolder] = createSignal(untrack(() => props.folder));
  const [name, setName] = createSignal("");
  const valid = () => /^https?:\/\/\S+$/.test(url());
  return (
    <Modal open onOpenChange={() => props.onClose()} title="New File" size="md">
      <form
        class="space-y-4 px-6 pb-5"
        onSubmit={(e) => {
          e.preventDefault();
          download.mutate({ url: url(), directory: folder(), name: name() || undefined });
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
            options={Object.entries(FOLDERS).map(([value, label]) => ({ value, label }))}
            onChange={setFolder}
          />
        </div>
        <TextField label="Name" placeholder="From the link" value={name()} onChange={setName} />
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid()}>
            Download
          </Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}
