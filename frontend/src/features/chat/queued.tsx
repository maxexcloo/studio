import { Show } from "solid-js";

import type { ChatMessage } from "../../api/types.gen";
import { useDeleteMessage, useSteer } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Sent } from "./attachments";
import { Said } from "./bubbles";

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
      <Said message={props.message} />
      <div class="flex gap-0.5 text-muted">
        <Show when={props.message.queue !== "steer"}>
          <Button
            variant="ghost"
            size="sm"
            title="Sends this into the reply at its next step."
            disabled={steer.isPending}
            onClick={() => steer.mutate({ id: props.id, messageId: props.message.id })}
          >
            Steer
          </Button>
        </Show>
        <Button
          variant="ghost"
          size="sm"
          title="Drops this queued message."
          disabled={remove.isPending}
          onClick={() => remove.mutate({ id: props.id, messageId: props.message.id })}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}
