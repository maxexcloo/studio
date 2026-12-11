import { ChatList } from "./list";

/** The phone's conversation list, left of Chat in the pager. */
export default function Conversations() {
  return (
    <div class="flex h-full flex-col px-(--page-inset) pb-(--safe-bottom)">
      <ChatList />
    </div>
  );
}
