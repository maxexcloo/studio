import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, Errored, Loading, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { chatItems, useChats, useDeleteChats, useRenameChat } from "../../queries/chat";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { LoadingState } from "../../ui/empty";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";
import { holdSwipes, scrollers } from "../shell/pages";
import {
  current,
  deleting,
  renaming,
  setCurrent,
  setDeleting,
  setRenaming,
  setShown,
} from "./current";
import { handover } from "./links";
import { ChatList } from "./list";
import { selecting, setSelected, setSelecting } from "./selection";
import { Thread } from "./thread";

/** Chat: the list as a sidebar beside the thread on desktop; on phones the list is the home and the thread opens over it. */
export default function Chat() {
  const location = useLocation();
  const list = () => !desktop() && location.pathname === "/chat" && !handover();
  return (
    <div class="flex h-full">
      <Show when={desktop()}>
        <aside aria-label="Chats" class="flex w-72 shrink-0 flex-col border-r border-separator p-3">
          <ChatList />
        </aside>
      </Show>
      <Show when={list()}>
        <PhoneList />
      </Show>
      <Show when={!list()}>
        <Loading fallback={<LoadingState label="Loading Chat" />}>
          <Open />
        </Loading>
      </Show>
      <Dialogs />
    </div>
  );
}

/** The open chat: a handed-over draft starts a new one; otherwise the one picked, or the latest. */
function Open() {
  const chats = useChats(() => "");
  const location = useLocation();
  const navigate = useNavigate();
  // `/chat/<id>` opens that chat, which the page keeps while another page shows.
  const linked = () => {
    const [, p, chat] = location.pathname.split("/");
    return p === "chat" ? chat : undefined;
  };
  createEffect(linked, (chat) => {
    if (chat) setCurrent(chat);
  });
  const id = () =>
    handover() ? "new" : (linked() ?? current() ?? chatItems(chats.data)[0]?.id ?? "new");
  createEffect(id, (chat) => void setShown(chat));
  // A bare `/chat` takes the address of the chat it shows; on phones it is the list.
  createEffect(
    () => (location.pathname === "/chat" && (desktop() || handover()) ? id() : undefined),
    (chat) => {
      if (chat) navigate(`/chat/${chat}`, { replace: true, scroll: false });
    },
  );
  return (
    <Errored
      fallback={(_e, reset) => (
        <div class="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted">
          This chat couldn't load.
          <Button
            variant="secondary"
            onClick={() => {
              setCurrent(undefined);
              navigate("/chat", { replace: true });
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
  const remove = useDeleteChats();
  const navigate = useNavigate();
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
        size="sm"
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
        title={
          deleting()?.length === 1
            ? `Delete ${deleting()![0].title}`
            : `Delete ${deleting()?.length} Chats`
        }
        action="Delete"
        danger
        onConfirm={() => {
          const list = deleting()!;
          if (list.some((c) => c.id === current())) {
            setCurrent(undefined);
            navigate("/chat", { replace: true });
          }
          void remove.mutate(list).then((results) => {
            if (!selecting()) return;
            const failed = list.filter((_, i) => results[i].status === "rejected");
            setSelected(new Set(failed.map((c) => c.id)));
            if (!failed.length) setSelecting(false);
          });
        }}
      >
        {deleting()?.length === 1
          ? "The chat and its messages are"
          : "The chats and their messages are"}{" "}
        deleted. Results {deleting()?.length === 1 ? "it" : "they"} made stay in your gallery.
      </Confirm>
    </>
  );
}

/**
 * The phone's chat list, which holds the pager's swipes so a swipe forward opens the chat it shows;
 * an open chat lets them go, so a swipe forward reaches the gallery and one back its list.
 */
function PhoneList() {
  holdSwipes("chat");
  return (
    <div class="flex min-w-0 flex-1 flex-col px-3 pt-2 pb-(--safe-bottom)">
      <ChatList scroller={(el) => scrollers.set("chat", el)} />
    </div>
  );
}
