import { Show } from "solid-js";

import type { ChatMessage } from "../../api/types.gen";
import { useDeleteMessage, useSteer } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Sent } from "./attachments";

/**
 * A message waiting for the reply to end. Steer sends it into the reply at its next step, or
 * straight away when none is running; Remove drops it.
 */
export function Queued(props: { id: string; message: ChatMessage }) {
  const remove = useDeleteMessage();
  const steer = useSteer();
  return (
    <div class="flex flex-col items-end gap-1 opacity-60">
      <Sent message={props.message} small />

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
