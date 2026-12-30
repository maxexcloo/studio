import { createEffect, createMemo, createSignal, flush } from "solid-js";

import { api } from "../../../api/client";
import { thumbUrl } from "../../../api/media";
import type { ChatFile } from "../../../api/types.gen";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { onEvent } from "../../../queries/account/events";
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

/** Whose attachments: a chat's, by its ID, New Chat's, or those of a draft handed to it, which keeps its own. */
type Owner = string | object;
/** New Chat's, until it is sent: the next one's are another's. */
let fresh = {};
const ownerOf = (chat: string): Owner => (chat === "new" ? fresh : chat);
/**
 * What waits to be sent, apart from the message box: it stays with its chat as the box shows another,
 * or is made anew for another width. This tab holds it, so a reload lets it go.
 */
const [held, setHeld] = createSignal<ReadonlyMap<Owner, Attachment[]>>(new Map());
const none: Attachment[] = [];
/** Pictures shown from this device until each is uploaded, then let go. */
const blobs = new Set<string>();
/** Where what is still on its way to a draft sent, or a chat refused, goes instead. */
const moved = new Map<Owner, Owner>();
const nowAt = (of: Owner): Owner => (moved.has(of) ? nowAt(moved.get(of)!) : of);
const write = (edit: (all: Map<Owner, Attachment[]>) => void) =>
  void setHeld((all) => {
    const now = new Map(all);
    edit(now);
    if (blobs.size) {
      const live = new Set([...now.values()].flatMap((list) => list.map((x) => x.url)));
      for (const url of blobs)
        if (!live.has(url)) {
          blobs.delete(url);
          URL.revokeObjectURL(url);
        }
    }
    return now;
  });
const change = (
  of: Owner,
  next: (list: Attachment[]) => Attachment[],
  start: Attachment[] = none,
) =>
  write((all) => {
    const to = nowAt(of);
    all.set(to, next(all.get(to) ?? (to === of ? start : none)));
  });
onAccountReset(() => {
  write((all) => all.clear());
  moved.clear();
});
onEvent("chat.conversation.deleted", ({ id }) => write((all) => all.delete(id)));

/**
 * Moves what waits in `from` to a chat, after `first` and before what is there already, in one step
 * so its pictures still show. An upload under way, or a frame being made, follows it.
 */
export const moveAttachments = (from: Owner, chat: string, first: Attachment[] = none) => {
  const to = ownerOf(chat);
  moved.set(from, to);
  if (from === fresh) fresh = {};
  write((all) => {
    all.set(to, [...first, ...(all.get(from) ?? none), ...(all.get(to) ?? none)]);
    all.delete(from);
  });
};
/** Puts what a failed send held back in its chat, before what was attached since. */
export const attachAgain = (chat: string, items: Attachment[]) =>
  change(ownerOf(chat), (list) => [...items, ...list]);

/**
 * The open chat's attachments: images, uploaded as they're added while the model reads them, and PDFs
 * (while it reads them) and text files, stored for the message. `handed` is a draft given to a new
 * chat from elsewhere, whose own come first.
 */
export function useAttachments(
  chat: () => string,
  handed: () => { images: number[]; files?: { name: string; text: string }[] } | undefined,
  readsImages: () => boolean,
  readsDocuments: () => boolean,
) {
  const upload = useUpload();
  const start = createMemo((): Attachment[] => {
    const draft = handed();
    return draft
      ? [
          ...draft.images.map((id) => ({
            key: keySeq++,
            name: "Image",
            id,
            url: thumbUrl({ id }),
          })),
          ...(draft.files ?? []).map((f) => ({ key: keySeq++, ...f })),
        ]
      : none;
  });
  const owner = (): Owner => handed() ?? ownerOf(chat());
  const attachments = () => held().get(owner()) ?? start();
  const setAttachments = (next: (list: Attachment[]) => Attachment[]) =>
    change(owner(), next, start());
  const attach = (files: FileList | File[]) => {
    // Its chat, which another may stand in for by the time it is stored.
    const of = owner(),
      from = start();
    const put = (next: (list: Attachment[]) => Attachment[]) => change(of, next, from);
    for (const file of files) {
      const a: Attachment = { key: keySeq++, name: file.name };
      // Before its upload, whose transaction would hold it back.
      const show = () => {
        put((l) => [...l, a]);
        flush();
      };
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
          put((l) =>
            l.flatMap((x) =>
              x.key !== a.key ? [x] : id ? [{ ...x, id, url: thumbUrl({ id }) }] : [],
            ),
          );
        };
        show();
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
        show();
        // A file Studio refuses (not text, say) drops off with its reason.
        uploadChatFile(file).then(
          (f) =>
            put((l) => l.map((x) => (x.key === a.key ? { ...x, fileId: f.id, stored: f } : x))),
          (e: Error) => {
            toast.error(`${file.name}: ${e.message}`);
            put((l) => l.filter((x) => x.key !== a.key));
          },
        );
      }
    }
  };
  /** Attaches to the chat open as it is asked for, whichever is by the time there is something to. */
  const adder = () => {
    const of = owner(),
      initialList = start();
    return (a: Omit<Attachment, "key">) =>
      change(of, (l) => [...l, { ...a, key: keySeq++ }], initialList);
  };
  /** Makes a handed draft's attachments the person's own, as words typed in it are. */
  const keep = () => {
    if (handed() && !held().has(owner())) setAttachments((l) => l);
  };
  /** Gives the chat a draft starts what stays attached, as its model can't read it. */
  const leaveWith = (id: string) => moveAttachments(owner(), id);
  // A handed draft let go leaves New Chat what the person made theirs, as it does the words.
  createEffect(handed, (now, was) => {
    if (was && !now && held().has(was)) moveAttachments(was, "new");
  });
  const uploading = () => attachments().some((a) => (a.url && !a.id) || (a.file && !a.fileId));
  return { attachments, setAttachments, adder, attach, keep, leaveWith, uploading };
}

/** Stores a PDF or text file for a message to carry, as its own file rather than pasted text. */
export const uploadChatFile = (file: File) =>
  api.request("POST /api/plugins/chat/files", { query: { name: file.name }, body: file });
