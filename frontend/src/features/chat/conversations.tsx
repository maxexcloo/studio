import { Page } from "../../ui/page";
import { ChatList } from "./list";

/** The phone's conversation list, left of Chat in the pager, as wide as a sheet on wider phones. */
export default function Conversations() {
  return (
    <div class="h-full pb-(--safe-bottom)">
      <Page class="flex h-full max-w-xl flex-col">
        <ChatList />
      </Page>
    </div>
  );
}
