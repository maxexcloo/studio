import { Upload } from "lucide";
import { createSignal, createUniqueId, onCleanup, Show } from "solid-js";

import type { AgentDownload } from "../../api/types.gen";
import { bytes } from "../../lib/format";
import { useDownload, useStopDownload, useUploadFile } from "../../queries/library";
import { Button } from "../../ui/button";
import { ErrorMessage } from "../../ui/error-message";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { Progress } from "../../ui/progress";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";

export const FOLDERS: Record<string, string> = { loras: "LoRAs", models: "Models" };

const STATE: Record<string, string> = {
  cancelled: "Stopped",
  done: "Done",
  failed: "Failed",
  queued: "Queued",
};

export function DownloadRow(props: { download: AgentDownload }) {
  const stop = useStopDownload();
  const retry = useDownload();
  const d = () => props.download;
  const pct = () => Math.round((d().received / (d().total || 1)) * 100);
  const active = () => d().state === "downloading" || d().state === "queued";
  // The checksum lets studio-agent pick a stopped download up where it left off.
  const again = () =>
    retry.mutate({ url: d().url, directory: d().directory, name: d().name, sha256: d().sha256 });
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
                : d().state === "cancelled"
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
          {d().error ??
            `${bytes(d().received)} of ${bytes(d().total ?? 0)} · ${FOLDERS[d().directory] ?? d().directory}`}
        </p>
      </div>
      <Show
        when={active()}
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

/** New File's dialog, which downloads a link or uploads a file onto Radiance's disks. */
export function AddFile(props: { open: boolean; onClose: () => void }) {
  const download = useDownload();
  const upload = useUploadFile();
  const [url, setUrl] = createSignal("");
  const [file, setFile] = createSignal<File | null>(null);
  const [folder, setFolder] = createSignal("loras");
  const [name, setName] = createSignal("");
  const [sent, setSent] = createSignal(0);
  // Closing the dialog stops an upload in flight.
  const stop = new AbortController();
  onCleanup(() => stop.abort());
  const close = () => {
    stop.abort();
    props.onClose();
  };
  const form = createUniqueId();
  const valid = () => file() !== null || /^https?:\/\/\S+$/.test(url());
  const submit = () => {
    const chosen = file();
    if (!chosen) {
      download.mutate({ url: url(), directory: folder(), name: name() || undefined });
      props.onClose();
      return;
    }
    setSent(0);
    upload
      .mutate({
        directory: folder(),
        name: name() || chosen.name,
        file: chosen,
        signal: stop.signal,
        onProgress: setSent,
      })
      // The dialog shows a failure itself.
      .then(props.onClose, () => {});
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={close}
      title="New File"
      size="md"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!valid() || upload.isPending}>
            {file() ? "Upload" : "Download"}
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Show
          when={file()}
          fallback={
            <>
              <TextField
                label="Link"
                placeholder="https://civitai.com/api/download/…"
                value={url()}
                onChange={setUrl}
              />
              <label class="flex min-h-row cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-border text-sm text-muted hover:bg-default">
                <Icon of={Upload} class="size-4" />
                Or Upload From This Device
                <input
                  type="file"
                  accept=".safetensors,.gguf,.rad"
                  aria-label="Upload a File"
                  class="sr-only"
                  onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)}
                />
              </label>
            </>
          }
        >
          {(chosen) => (
            <Labelled label="File">
              <div class="flex items-center gap-2">
                <span class="min-w-0 flex-1 truncate text-sm">
                  {chosen().name} · {bytes(chosen().size)}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={upload.isPending}
                  onClick={() => setFile(null)}
                >
                  Clear
                </Button>
              </div>
            </Labelled>
          )}
        </Show>
        <Labelled label="Folder">
          <Select
            label="Folder"
            value={folder()}
            options={Object.entries(FOLDERS).map(([value, label]) => ({ value, label }))}
            onChange={setFolder}
          />
        </Labelled>
        <TextField
          label="Name"
          placeholder={file() ? "From the file" : "From the link"}
          value={name()}
          onChange={setName}
        />
        <Show when={upload.isPending}>
          <div class="space-y-1.5">
            <Progress value={sent()} label={`Uploading ${file()?.name ?? ""}`} />
            <p class="text-xs text-muted tabular-nums">Uploading · {sent()}%</p>
          </div>
        </Show>
        <Show when={upload.error}>{(error) => <ErrorMessage>{error().message}</ErrorMessage>}</Show>
      </form>
    </Modal>
  );
}
