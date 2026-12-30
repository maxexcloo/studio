import { createSignal, onCleanup } from "solid-js";

import { api } from "../../../api/client";
import { thumbUrl } from "../../../api/media";
import type { ChatFile } from "../../../api/types.gen";
import { useUpload } from "../../../queries/media/media";
import { toast } from "../../../ui/notices/toast";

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

/** Stores a PDF or text file for a message to carry, as its own file rather than pasted text. */
export const uploadChatFile = (file: File) =>
  api.request("POST /api/plugins/chat/files", { query: { name: file.name }, body: file });
