import { useParams } from "react-router";

import { usePhone } from "../../ui/usePhone";
import { ChatList } from "./ChatList";
import { ChatThread } from "./ChatThread";

import classes from "./Chat.module.css";

/**
 * Chat: desktop keeps the conversations beside the open one, where `/chat` is a new chat; phones
 * show `/chat` as the list, `/chat/new` as a new chat and `/chat/:id` as a conversation.
 */
export function ChatPage() {
  const phone = usePhone();
  const param = useParams().id;
  const id = param === "new" ? undefined : param;
  if (phone) return param ? <ChatThread key={param} id={id} /> : <ChatList />;
  return (
    <div className={classes.page}>
      <ChatList current={id} />
      <ChatThread key={id ?? "new"} id={id} />
    </div>
  );
}
