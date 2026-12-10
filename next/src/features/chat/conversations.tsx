import { MessageSquarePlus } from "lucide";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { ChatList, useOpenChat } from "./list";

/** The phone's conversation list, left of Chat in the pager. */
export default function Conversations() {
  const openChat = useOpenChat();
  return (
    <div class="flex h-full flex-col px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div class="flex h-12 shrink-0 items-center gap-1">
        <h2 class="flex-1 text-base font-medium">Chats</h2>
        <Button variant="ghost" label="New Chat" onClick={() => openChat("new")}>
          <Icon of={MessageSquarePlus} />
        </Button>
      </div>
      <ChatList />
    </div>
  );
}
