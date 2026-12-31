import { useQuery } from "@tanstack/solid-query";
import { Upload } from "lucide";
import { createSignal, createUniqueId, Show, untrack } from "solid-js";

import { MAX_LINK } from "../../../api/types.gen";
import { civitaiLink, civitaiVersion } from "../../../app/browse/civitai-link";
import { createSearch } from "../../../lib/lists/search";
import { bytes, fileTitle } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { closeThen, ready } from "../../../queries/client/client";
import { useDownload, useFiles } from "../../../queries/library/library";
import { Button } from "../../../ui/buttons/button";
import { Select } from "../../../ui/fields/select";
import { TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { toast } from "../../../ui/notices/toast";
import { Labelled } from "../../../ui/rows/group";
import { FOLDERS } from "../../activity/transfers";
import { civitaiQueries } from "../../civitai/cache";
import { useMine } from "../../civitai/civitai-mine";
import { installable } from "../../civitai/civitai-options";
import { useInstall, useUploadFile } from "./queries";
import { diskOf, SourceSearch } from "./source-search";

const KINDS = { loras: "lora", models: "model" } as const;

/**
 * New File's dialog, which downloads a link or uploads a file onto Radiance's disks; with a kind,
 * New LoRA's or New Model's, which installs into that kind's folder. A link into the LoRAs or
 * Models folder installs through Library, a Civitai one with its details, shown before it starts.
 * With an offer it asks about one thing something else needs, starting from where that is.
 */
export function AddFile(props: {
  open: boolean;
  onClose: () => void;
  kind?: "lora" | "model";
  offer?: {
    title: string;
    note: string;
    /** A link, or words to search for. */
    from: string;
    /** Goes on to what is asked about next, once this one is sent. */
    next: () => void;
    skip: () => void;
    /** Its file, once that is uploaded or its download starts, or nothing where it couldn't. */
    installed: (file?: { name: string }) => void;
  };
}) {
  const download = useDownload();
  const install = useInstall();
  const upload = useUploadFile();
  const me = useMe();
  const mine = useMine();
  // The field takes a link, or words to search Civitai and Hugging Face for.
  const [url, q, setUrl] = createSearch(untrack(() => props.offer?.from));
  const searched = () => (q() && !/^https?:\/\//.test(q()) ? q() : undefined);
  const [file, setFile] = createSignal<File | null>(null);
  const [picked, setFolder] = createSignal("loras");
  // A LoRA no model here runs turns the dialog to finding that model first.
  const [as, setAs] = createSignal(untrack(() => props.kind));
  const folder = () => (as() ? `${as()}s` : picked());
  // A model goes to the first disk unless another is picked, asked only where there are several.
  const files = useFiles();
  const disks = () => (folder() === "models" ? (ready(files)?.modelDirs ?? []) : []);
  const [disk, setDisk] = createSignal("");
  const modelDir = () => (disks().length > 1 ? disk() || disks()[0] : undefined);
  const [name, setName] = createSignal("");
  const form = createUniqueId();
  const kind = () => (name() ? undefined : KINDS[folder() as keyof typeof KINDS]);
  const link = () => (hasPlugin(me, "civitai") && kind() ? civitaiLink(url()) : undefined);
  const asked = () => {
    const l = link();
    return l && "version" in l ? l.version : undefined;
  };
  const page = () => {
    const l = link();
    return l && "model" in l ? l.model : undefined;
  };
  // A version link names its model only through Civitai.
  const resource = useQuery(() => ({
    ...civitaiQueries.resources([String(asked())], []),
    enabled: !!asked() && !page(),
  }));
  const modelId = () => page() ?? ready(resource)?.items?.[0]?.modelId;
  const model = useQuery(() => ({
    ...civitaiQueries.model(modelId() ?? 0),
    enabled: !!modelId(),
  }));
  // The version Civitai's own sheet opens on, which is the one installed.
  const version = () => {
    const m = ready(model);
    return m && civitaiVersion(m.modelVersions ?? [], mine.takers, asked());
  };
  // Civitai installs LoRAs only; Files downloads anything else as it is.
  const problem = () => {
    const m = ready(model),
      v = version();
    if (!link() || !m || !v) return;
    if (!installable(m.type)) return as() ? "Studio installs LoRAs from Civitai." : undefined;
    if (v.earlyAccess) return "This version is in early access on Civitai.";
  };
  const preview = () => {
    const m = ready(model),
      v = version();
    if (!link() || !m || !v) return;
    const f = v.files?.find((f) => f.install);
    return [m.name, v.name, v.baseModel, f && bytes(f.sizeKB * 1024)].filter(Boolean).join(" · ");
  };
  // The base model a Civitai LoRA is made for, when no model here runs it.
  const unserved = () => {
    const m = ready(model),
      v = version();
    if (link() && m && v && installable(m.type) && v.baseModel && !mine.takers(v.baseModel).length)
      return v.baseModel;
  };
  const installing = () => {
    const m = ready(model);
    return !!kind() && !(link() && m && !installable(m.type));
  };
  const valid = () => file() !== null || (/^https?:\/\/\S+$/.test(url()) && !problem());
  // Each carries on in Activity, which shows its progress and any failure.
  const submit = () => {
    const offer = props.offer;
    const chosen = file(),
      v = version(),
      to = kind();
    if (chosen) {
      const named = name() || chosen.name;
      // Activity shows its progress; a notice tells when it lands, wherever the person is.
      upload.mutate({ directory: folder(), modelDir: modelDir(), name: named, file: chosen }).then(
        () => {
          toast.success(`${fileTitle(named)} is ready`);
          offer?.installed({ name: named });
        },
        () => offer?.installed(),
      );
    } else if (installing() && to)
      install
        .mutate({
          link:
            v && modelId()
              ? `https://civitai.com/models/${modelId()}?modelVersionId=${v.id}`
              : url(),
          kind: to,
          modelDir: modelDir(),
        })
        .then(offer?.installed, () => offer?.installed());
    else
      download
        .mutate({
          url: url(),
          directory: folder(),
          modelDir: modelDir(),
          name: name() || undefined,
        })
        .then(offer?.installed, () => offer?.installed());
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={
        props.offer?.title ??
        (as() === "model" ? "New Model" : as() === "lora" ? "New LoRA" : "New File")
      }
      size="md"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={props.offer?.skip ?? props.onClose}>
            {props.offer ? "Skip" : "Cancel"}
          </Button>
          <Button type="submit" form={form} disabled={!valid()}>
            {file() ? "Upload" : installing() ? "Install" : "Download"}
          </Button>
        </DialogFooter>
      }
    >
      <form
        id={form}
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (props.open) closeThen(props.offer?.next ?? props.onClose, submit);
        }}
      >
        <Show when={props.offer?.note}>{(note) => <p class="text-sm text-muted">{note()}</p>}</Show>
        <Show
          when={file()}
          fallback={
            <>
              <TextField
                label="Link or Search"
                placeholder={
                  kind() === "lora" && hasPlugin(me, "civitai")
                    ? "Paste a link, or search Civitai and Hugging Face"
                    : "Paste a link, or search Hugging Face"
                }
                maxLength={MAX_LINK}
                value={url()}
                onChange={setUrl}
              />
              <Show when={searched()}>
                {(words) => (
                  <SourceSearch q={words()} kind={kind()} modelDir={modelDir()} onPick={setUrl} />
                )}
              </Show>
              <Show when={preview()}>
                {(p) => (
                  <Labelled label="From Civitai">
                    <p class="text-sm">{p()}</p>
                    <Show when={problem()}>{(why) => <ErrorMessage>{why()}</ErrorMessage>}</Show>
                    <Show when={!problem() && unserved()}>
                      {(base) => (
                        <div class="flex items-center gap-2">
                          <p class="min-w-0 flex-1 text-sm text-muted">
                            No model here runs {base()} LoRAs yet
                          </p>
                          {/* An offer asks about the model on its own. */}
                          <Show when={!props.offer}>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setAs("model");
                                setUrl(base());
                              }}
                            >
                              Find a Model
                            </Button>
                          </Show>
                        </div>
                      )}
                    </Show>
                  </Labelled>
                )}
              </Show>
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
        <Show when={!as()}>
          <Select
            label="Folder"
            value={folder()}
            options={Object.entries(FOLDERS).map(([value, label]) => ({ value, label }))}
            onChange={setFolder}
          />
        </Show>
        <Show when={modelDir()}>
          {(value) => (
            <Select
              label="Disk"
              value={value()}
              options={disks().map((dir) => {
                const d = diskOf(ready(files), "models", dir);
                return { value: dir, label: dir, description: d && `${bytes(d.free)} Free` };
              })}
              onChange={setDisk}
            />
          )}
        </Show>
        <Show when={!as()}>
          <TextField
            label="Name"
            placeholder={file() ? "From the file" : "From the link"}
            value={name()}
            onChange={setName}
          />
        </Show>
      </form>
    </Modal>
  );
}
