import { MessageSquarePlus } from "lucide";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { useOpenChat } from "./rows";

/** New Chat, at the top left of the list and, on phones, of the open chat. */
export function NewChat(props: { class?: string }) {
  const openChat = useOpenChat();
  return (
    <Button variant="ghost" label="New Chat" class={props.class} onClick={() => openChat("new")}>
      <Icon of={MessageSquarePlus} />
    </Button>
  );
}
