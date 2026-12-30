import { FileText, X } from "lucide";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { ChatFile, ChatMessage } from "../../api/types.gen";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { follow } from "../../lib/history/link";
import { useUpload } from "../../queries/media/media";
import { Button } from "../../ui/buttons/button";
import { Spinner } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { toast } from "../../ui/notices/toast";
import { uploadChatFile } from "./queries";

/**
 * Something to send: an image (`url`, then its media `id` once uploaded), a file stored for the
 * message (`file` is set and `fileId` once stored; `pdf` for a PDF), or text handed over to paste in.
 */
export type Attachment = {
  key: number;
  name: string;
  url?: string;
  id?: number;
  file?: true;
  fileId?: number;
  /** The file as Studio stored it, for its message to show before it is saved. */
  stored?: ChatFile;
  pdf?: boolean;
  text?: string;
  /** Why the last send refused it. */
  error?: string;
};
let keySeq = 0;

/** Text files by type, with the extensions browsers type as nothing or as binary. */
export const textTypes =
  "text/*,application/json,application/xml,application/x-yaml,.md,.json,.jsonl,.yaml,.yml,.toml,.csv,.tsv,.log,.go,.ts,.tsx,.py,.sh,.sql";
/** The largest file Studio stores for a message. */
const MAX_FILE = 32 * 1024 * 1024;
const isPdf = (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/**
 * Images, uploaded as they're added while the model reads them, and PDFs (while it reads them) and
 * text files, stored for the message, starting from the given ones.
 */
export function useAttachments(
  start: () => { images: number[]; files?: { name: string; text: string }[] },
  readsImages: () => boolean,
  readsDocuments: () => boolean,
) {
  const upload = useUpload();
  const [attachments, setRawAttachments] = createSignal<Attachment[]>(() => [
    ...start().images.map((id) => ({ key: keySeq++, name: "Image", id, url: thumbUrl({ id }) })),
    ...(start().files ?? []).map((f) => ({ key: keySeq++, ...f })),
  ]);
  const blobs = new Set<string>();
  const revoke = (url?: string) => {
    if (url && blobs.delete(url)) URL.revokeObjectURL(url);
  };
  const setAttachments = (next: Attachment[] | ((prev: Attachment[]) => Attachment[])) => {
    setRawAttachments((prev) => {
      const list = typeof next === "function" ? next(prev) : next;
      if (blobs.size) {
        const live = new Set(list.map((x) => x.url));
        for (const url of blobs) if (!live.has(url)) revoke(url);
      }
      return list;
    });
  };
  onCleanup(() => {
    for (const url of blobs) URL.revokeObjectURL(url);
    blobs.clear();
  });
  const attach = (files: FileList | File[]) => {
    for (const file of files) {
      const a: Attachment = { key: keySeq++, name: file.name };
      const image = file.type.startsWith("image/");
      if (image && !readsImages()) {
        toast.error(`This text model can't read images, so ${file.name} wasn't attached.`);
        continue;
      }
      if (image) {
        const blobUrl = URL.createObjectURL(file);
        blobs.add(blobUrl);
        a.url = blobUrl;
        // A failed upload drops the attachment; the shared toast reports a failed request.
        const settle = (id?: number) => {
          setAttachments((l) =>
            l.flatMap((x) =>
              x.key !== a.key ? [x] : id ? [{ ...x, id, url: thumbUrl({ id }) }] : [],
            ),
          );
          revoke(blobUrl);
        };
        upload.mutate([file]).then(
          (r) => {
            if (!r?.[0]?.media)
              toast.error(
                r?.[0]?.error
                  ? `${file.name}: ${r[0].error}`
                  : `${file.name} couldn't be uploaded.`,
              );
            settle(r?.[0]?.media?.id);
          },
          () => settle(),
        );
      } else {
        const pdf = isPdf(file);
        if (pdf && !readsDocuments()) {
          toast.error(`This text model can't read PDFs, so ${file.name} wasn't attached.`);
          continue;
        }
        if (file.size > MAX_FILE) {
          toast.error(`${file.name} is over 32 MB, so it wasn't attached.`);
          continue;
        }
        Object.assign(a, { file: true, pdf });
        // A file Studio refuses (not text, say) drops off with its reason.
        uploadChatFile(file).then(
          (f) =>
            setAttachments((l) =>
              l.map((x) => (x.key === a.key ? { ...x, fileId: f.id, stored: f } : x)),
            ),
          (e: Error) => {
            toast.error(`${file.name}: ${e.message}`);
            setAttachments((l) => l.filter((x) => x.key !== a.key));
          },
        );
      }
      setAttachments((l) => [...l, a]);
    }
  };
  const add = (a: Omit<Attachment, "key">) =>
    setAttachments((l) => [...l, { ...a, key: keySeq++ }]);
  const uploading = () => attachments().some((a) => (a.url && !a.id) || (a.file && !a.fileId));
  return { attachments, setAttachments, add, attach, uploading };
}

/** The attachments waiting to be sent, each with Remove. */
export const Attachments = (props: { items: Attachment[]; onRemove: (key: number) => void }) => (
  <Show when={props.items.length}>
    <div class="flex flex-wrap gap-1.5 p-1">
      <For each={props.items}>
        {(a) => (
          <span class="flex h-11 items-center gap-2 rounded-md bg-default pr-1 pl-1 text-xs">
            <Show when={a.url} fallback={<Icon of={FileText} class="ml-1" />}>
              <img src={a.url} alt="" class="size-9 rounded-sm object-cover" />
            </Show>
            <span class="flex max-w-32 flex-col">
              <span class="truncate">{a.name}</span>
              <Show when={a.error}>
                <span class="truncate text-danger" title={a.error}>
                  {a.error}
                </span>
              </Show>
            </span>
            <Show when={(a.url && !a.id) || (a.file && !a.fileId)}>
              <Spinner />
            </Show>
            <Button
              variant="ghost"
              size="sm"
              label={`Remove ${a.name}`}
              onClick={() => props.onRemove(a.key)}
            >
              <Icon of={X} />
            </Button>
          </span>
        )}
      </For>
    </div>
  </Show>
);

/**
 * A sent message's images, which open in the viewer among all the chat shows, and files, which open
 * in a new tab.
 */
export function Sent(props: { message: ChatMessage; small?: boolean }) {
  const openViewer = useOpenViewer();
  return (
    <Show when={props.message.images?.length || props.message.files?.length}>
      <div class="flex max-w-17/20 flex-wrap justify-end gap-1">
        <For each={props.message.images}>
          {(id) => (
            <a
              href={openViewer.href({ id, kind: "image" })}
              data-id={id}
              onClick={(e) => follow(e, () => openViewer({ id, kind: "image" }))}
              draggable="false"
              aria-label="Open Image"
              class="overflow-hidden rounded-md outline-none focus-visible:status-focused"
            >
              <img
                src={thumbUrl({ id })}
                alt=""
                class={["object-cover", props.small ? "size-16" : "size-24"]}
              />
            </a>
          )}
        </For>
        <For each={props.message.files}>
          {(f) => (
            <a
              href={`/api/plugins/chat/files/${f.id}`}
              target="_blank"
              rel="noopener"
              class="flex h-11 items-center gap-2 rounded-md bg-default px-2 text-xs outline-none hover:bg-default-hover focus-visible:status-focused"
            >
              <Icon of={FileText} />
              <span class="max-w-40 truncate">{f.name}</span>
            </a>
          )}
        </For>
      </div>
    </Show>
  );
}
