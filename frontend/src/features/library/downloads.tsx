import { Upload } from "lucide";
import { createSignal, createUniqueId, Show } from "solid-js";

import { MAX_LINK } from "../../api/types.gen";
import { bytes } from "../../lib/format";
import { useDownload, useUploadFile } from "../../queries/library";
import { Button } from "../../ui/button";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { Select } from "../../ui/select";
import { TextField } from "../../ui/text-field";
import { FOLDERS } from "../activity/transfers";

/** New File's dialog, which downloads a link or uploads a file onto Radiance's disks. */
export function AddFile(props: { open: boolean; onClose: () => void }) {
  const download = useDownload();
  const upload = useUploadFile();
  const [url, setUrl] = createSignal("");
  const [file, setFile] = createSignal<File | null>(null);
  const [folder, setFolder] = createSignal("loras");
  const [name, setName] = createSignal("");
  const form = createUniqueId();
  const valid = () => file() !== null || /^https?:\/\/\S+$/.test(url());
  // Either carries on in Activity, which shows its progress and any failure.
  const submit = () => {
    const chosen = file();
    if (chosen)
      upload
        .mutate({ directory: folder(), name: name() || chosen.name, file: chosen })
        .catch(() => {});
    else download.mutate({ url: url(), directory: folder(), name: name() || undefined });
    props.onClose();
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={props.onClose}
      title="New File"
      size="md"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={props.onClose}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!valid()}>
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
                maxLength={MAX_LINK}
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
                <Button size="sm" variant="ghost" onClick={() => setFile(null)}>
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
      </form>
    </Modal>
  );
}
