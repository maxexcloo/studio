import { FileText, X } from "lucide";
import { For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { ChatMessage } from "../../api/types.gen";
import { useOpenViewer } from "../../app/viewer/viewer-link";
import { follow } from "../../lib/history/link";
import { Button } from "../../ui/buttons/button";
import { Spinner } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import type { Attachment } from "./unsent/attachments";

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
