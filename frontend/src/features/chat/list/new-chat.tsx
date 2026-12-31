import { MessageSquarePlus } from "lucide";

import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { useOpenChat } from "../conversation/open-chat";

/** New Chat, beside the list's search and on the right of an open chat's header. */
export function NewChat(props: { class?: string }) {
  const openChat = useOpenChat();
  return (
    <Button
      variant="ghost"
      label="New Chat"
      keys={SHORTCUTS.Chat.newChat.keys}
      class={props.class}
      onClick={() => openChat("new")}
    >
      <Icon of={MessageSquarePlus} />
    </Button>
  );
}
