import { For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { ChatMessage } from "../../api/types.gen";
import { useDeleteMessage, useSteer } from "../../queries/chat";
import { Button } from "../../ui/button";

/**
 * A message waiting for the reply to end. Steer sends it into the reply at its next step, or
 * straight away when none is running; Remove drops it.
 */
export function Queued(props: { id: string; message: ChatMessage }) {
  const remove = useDeleteMessage();
  const steer = useSteer();
  return (
    <div class="flex flex-col items-end gap-1 opacity-60">
      <Show when={props.message.images?.length}>
        <div class="flex max-w-17/20 flex-wrap justify-end gap-1">
          <For each={props.message.images}>
            {(id) => <img src={thumbUrl({ id })} alt="" class="size-16 rounded-sm object-cover" />}
          </For>
        </div>
      </Show>
      <Show when={props.message.content}>
        <p class="max-w-17/20 rounded-xl rounded-br-xs bg-default px-4 py-2 text-base whitespace-pre-wrap [overflow-wrap:anywhere] md:text-sm">
          {props.message.content}
        </p>
      </Show>
      <div class="flex gap-0.5 text-muted">
        <Show when={props.message.queue !== "steer"}>
          <Button
            variant="ghost"
            size="sm"
            disabled={steer.isPending}
            onClick={() => steer.mutate({ id: props.id, messageId: props.message.id })}
          >
            Steer
          </Button>
        </Show>
        <Button
          variant="ghost"
          size="sm"
          disabled={remove.isPending}
          onClick={() => remove.mutate({ id: props.id, messageId: props.message.id })}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}
