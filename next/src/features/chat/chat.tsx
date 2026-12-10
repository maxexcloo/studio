import { MessageSquarePlus } from "lucide";
import { createSignal, Errored, Loading, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { chatItems, useChats, useDeleteChat, useRenameChat } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";
import { current, deleting, renaming, setCurrent, setDeleting, setRenaming } from "./current";
import { handover } from "./links";
import { ChatList, openChat } from "./list";
import { Thread } from "./thread";

/** Chat: the list beside the thread on desktop; on phones the list is the pager page to the left. */
export default function Chat() {
  return (
    <div class="mx-auto flex h-full max-w-6xl gap-6 md:px-6">
      <Show when={desktop()}>
        <aside class="flex w-72 shrink-0 flex-col gap-2 pt-2 pb-4">
          <Button variant="secondary" class="w-full justify-start" onClick={() => openChat("new")}>
            <Icon of={MessageSquarePlus} />
            New Chat
          </Button>
          <ChatList />
        </aside>
      </Show>
      <Loading fallback={<LoadingState label="Loading Chat" />}>
        <Open />
      </Loading>
      <Dialogs />
    </div>
  );
}

/** The open chat: a handed-over draft starts a new one; otherwise the one picked, or the latest. */
function Open() {
  const chats = useChats(() => "");
  const id = () => (handover() ? "new" : (current() ?? chatItems(chats.data)[0]?.id ?? "new"));
  return (
    <Errored
      fallback={(_e, reset) => (
        <div class="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted">
          This chat couldn't load.
          <Button
            variant="secondary"
            onClick={() => {
              setCurrent(undefined);
              reset();
            }}
          >
            Retry
          </Button>
        </div>
      )}
    >
      <Thread id={id()} />
    </Errored>
  );
}

function Dialogs() {
  const rename = useRenameChat();
  const remove = useDeleteChat();
  const [title, setTitle] = createSignal(() => renaming()?.title ?? "");
  const save = () => {
    const c = renaming()!;
    if (title().trim()) rename.mutate({ ...c, title: title().trim() });
    setRenaming(undefined);
  };
  return (
    <>
      <Modal
        open={!!renaming()}
        onOpenChange={(open) => !open && setRenaming(undefined)}
        title="Rename Chat"
        class="w-[min(26rem,calc(100vw-2rem))]"
      >
        <form
          class="space-y-4 px-6 pb-5"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <TextField
            label="Title"
            value={title()}
            onChange={setTitle}
            class="[&_input]:text-base md:[&_input]:text-sm"
          />
          <DialogFooter>
            <Button variant="tertiary" onClick={() => setRenaming(undefined)}>
              Cancel
            </Button>
            <Button type="submit">Rename</Button>
          </DialogFooter>
        </form>
      </Modal>
      <Confirm
        open={!!deleting()}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title={`Delete ${deleting()?.title ?? "Chat"}`}
        action="Delete"
        danger
        onConfirm={() => {
          const c = deleting()!;
          remove.mutate(c.id);
          if (current() === c.id) setCurrent(undefined);
        }}
      >
        The chat and its messages are deleted. Results it made stay in your gallery.
      </Confirm>
    </>
  );
}
