import { ScrollText, X } from "lucide";

import type { ChatConversation } from "../../api/types.gen";
import { updateChat } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { editInstructions } from "./rows";

/** A chat's standing instructions on one line over its message box, to edit or clear. */
export function StandingInstructions(props: { conversation: ChatConversation }) {
  return (
    <div class="flex min-w-0 items-center gap-1 px-1 pb-1">
      <Button
        variant="ghost"
        size="sm"
        class="min-w-0 flex-1 justify-start gap-1.5"
        onClick={() => editInstructions(props.conversation)}
      >
        <Icon of={ScrollText} class="shrink-0" />
        <span class="shrink-0">Standing Instructions</span>
        <span class="min-w-0 truncate text-muted">
          {props.conversation.instructions?.split("\n").join(" · ")}
        </span>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        label="Clear Standing Instructions"
        onClick={() => void updateChat(props.conversation.id, { instructions: "" })}
      >
        <Icon of={X} />
      </Button>
    </div>
  );
}
