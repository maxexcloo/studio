import { Page } from "../../ui/page";
import { ChatList } from "./list";

/** The phone's conversation list, left of Chat in the pager. */
export default function Conversations() {
  return (
    <div class="h-full pb-(--safe-bottom)">
      <Page width="reading" class="flex h-full flex-col">
        <ChatList />
      </Page>
    </div>
  );
}
