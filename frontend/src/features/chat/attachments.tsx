import { FileText, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { useUpload } from "../../queries/media";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { toast } from "../../ui/toast";

export type Attachment = { key: number; name: string; url?: string; id?: number; text?: string };
let keySeq = 0;

/** Text files by type, with the extensions browsers type as nothing or as binary. */
export const textTypes =
  "text/*,application/json,application/xml,application/x-yaml,.md,.json,.jsonl,.yaml,.yml,.toml,.csv,.tsv,.log,.go,.ts,.tsx,.py,.sh,.sql";
/** Whether text read from a file is text: binary files carry NUL bytes or don't decode. */
const isText = (text: string) => !text.includes("\0") && !text.includes("\uFFFD");

/**
 * Images, uploaded as they're added while the model reads them, and text files, read in, starting
 * from the given ones.
 */
export function useAttachments(
  start: () => { images: number[]; files?: { name: string; text: string }[] },
  readsImages: () => boolean,
) {
  const upload = useUpload();
  const [attachments, setAttachments] = createSignal<Attachment[]>(() => [
    ...start().images.map((id) => ({ key: keySeq++, name: "Image", id, url: thumbUrl({ id }) })),
    ...(start().files ?? []).map((f) => ({ key: keySeq++, ...f })),
  ]);
  const attach = (files: FileList | File[]) => {
    for (const file of files) {
      const a: Attachment = { key: keySeq++, name: file.name };
      const image = file.type.startsWith("image/");
      if (image && !readsImages()) {
        toast.error(`This chat model can't read images, so ${file.name} wasn't attached.`);
        continue;
      }
      if (image) {
        a.url = URL.createObjectURL(file);
        // A failed upload drops the attachment; the shared toast reports a failed request.
        const settle = (id?: number) =>
          setAttachments((l) =>
            l.flatMap((x) => (x.key !== a.key ? [x] : id ? [{ ...x, id }] : [])),
          );
        upload.mutate([file]).then(
          (r) => {
            if (!r?.[0]?.media) toast.error(r?.[0]?.error || `${file.name} couldn't be uploaded.`);
            settle(r?.[0]?.media?.id);
          },
          () => settle(),
        );
      } else
        void file.text().then((t) => {
          if (!isText(t)) toast.error(`${file.name} isn't a text file or an image.`);
          setAttachments((l) =>
            l.flatMap((x) => (x.key !== a.key ? [x] : isText(t) ? [{ ...x, text: t }] : [])),
          );
        });
      setAttachments((l) => [...l, a]);
    }
  };
  const add = (a: Omit<Attachment, "key">) =>
    setAttachments((l) => [...l, { ...a, key: keySeq++ }]);
  // A text file counts until it's read, so it can't be sent empty.
  const uploading = () => attachments().some((a) => (a.url ? !a.id : a.text === undefined));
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
            <span class="max-w-32 truncate">{a.name}</span>
            <Show when={a.url && !a.id}>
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
