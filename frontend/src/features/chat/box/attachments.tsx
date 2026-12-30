import { FileText, X } from "lucide";
import { For, Show } from "solid-js";

import { Button } from "../../../ui/buttons/button";
import { Spinner } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import type { Attachment } from "../unsent/attachments";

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
