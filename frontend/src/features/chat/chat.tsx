import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createMemo, Errored, Loading, Show } from "solid-js";

import { StudioError } from "../../api/client";
import { documentScroller, scrollWithWindow } from "../../lib/document-scroll";
import { handover } from "../../lib/handover";
import { desktop, wide } from "../../lib/viewport";
import { useDeleteChats } from "../../queries/chat";
import { refetchFailed } from "../../queries/client";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty, LoadingState } from "../../ui/empty";
import { leaving, page, scrollers } from "../shell/pages";
import {
  current,
  deleting,
  setChatAtList,
  setCurrent,
  setDeleting,
  setShown,
  shown,
} from "./current";
import { ChatKeys } from "./keys";
import { ChatList } from "./list";
import { selecting, setSelected, setSelecting } from "./selection";
import { Thread } from "./thread";

/**
 * Chat: the list as a sidebar beside the thread on wide screens; on portrait tablets and phones the
 * list or the thread, as Iterate's.
 */
export default function Chat() {
  const location = useLocation();
  const atList = () => !wide() && location.pathname === "/chat" && !handover();
  return (
    <div class="flex h-full">
      <Show when={desktop()} fallback={<PhonePanes />}>
        <aside
          aria-label="Chats"
          hidden={!wide() && !atList()}
          class="flex min-w-0 flex-1 flex-col p-3 max-lg:animate-view-enter lg:w-80 lg:flex-none lg:border-r lg:border-separator"
        >
          <ChatList />
        </aside>
        <div hidden={atList()} class="flex min-h-0 min-w-0 flex-1 flex-col">
          <Loading fallback={<LoadingState label="Loading Chat" />}>
            <Open />
          </Loading>
        </div>
      </Show>
      <Dialogs />
      <Show when={page() === "chat"}>
        <ChatKeys />
      </Show>
    </div>
  );
}

/** The open chat: a handed-over draft starts a new one; otherwise the one last open, or none yet. */
function Open() {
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
  // A memo, so the thread hears only a change of chat, not every route change that leaves it.
  const id = createMemo(() => (handover() ? "new" : (linked() ?? current() ?? "new")));
  createEffect(id, (chat) => void setShown(chat));
  // A bare `/chat` takes the address of the chat it shows; where there is no room beside it, it is the list.
  createEffect(
    () => (location.pathname === "/chat" && (wide() || handover()) ? id() : undefined),
    (chat) => {
      if (chat) navigate(`/chat/${chat}`, { replace: true, scroll: false });
    },
  );
  return (
    <Errored
      fallback={(error, reset) => {
        // Another chat, or a new one, shows in its place.
        createEffect(id, (_chat, was) => {
          if (was) reset();
        });
        const failed = error();
        return failed instanceof StudioError && failed.status === 404 ? (
          <Empty
            action={
              <Button
                variant="secondary"
                onClick={() => navigate("/chat/new", { replace: true, scroll: false })}
              >
                New Chat
              </Button>
            }
          >
            Chat Not Found
          </Empty>
        ) : (
          <Empty
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  refetchFailed();
                  reset();
                }}
              >
                Try Again
              </Button>
            }
          >
            This chat couldn't load.
          </Empty>
        );
      }}
    >
      <Thread id={id()} />
    </Errored>
  );
}

function Dialogs() {
  const remove = useDeleteChats();
  const navigate = useNavigate();
  return (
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
          navigate("/chat", { replace: true, scroll: false });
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
  );
}

/**
 * A phone's list and open chat, one showing at a time in the page's flow so the window scrolls it
 * (lib/document-scroll.ts), each keeping its own place. The route picks the pane (`/chat` is the
 * list), while sideways swipes always move between app pages.
 */
function PhonePanes() {
  const location = useLocation();
  // A tab that slides Chat's list away keeps it showing until it has gone. The address leaves Chat
  // before the page does, and under a layer it isn't Chat's, so the pane showing then stays.
  const atList = createMemo<boolean>((was) => {
    if (page() !== "chat") return leaving()?.page === "chat" && !!was;
    if (!/^\/chat(\/|$)/.test(location.pathname)) return !!was;
    return location.pathname === "/chat" && !handover();
  });
  createEffect(
    () => (page() === "chat" ? atList() : undefined),
    (v) => {
      if (v !== undefined) setChatAtList(v);
    },
  );
  const key = (listed: boolean) => (listed ? "chat:list" : `chat:${shown() ?? "new"}`);
  createEffect(
    () => (page() === "chat" ? key(atList()) : undefined),
    (owner) => {
      if (!owner) return;
      scrollers.set("chat", documentScroller());
      return scrollWithWindow("page", owner);
    },
  );
  return (
    <div class="flex min-w-0 flex-1 touch-pan-y">
      <section aria-label="Chats" hidden={!atList()} class="flex min-w-0 flex-1 flex-col">
        <div class="flex flex-1 flex-col px-3 pt-2 pb-(--safe-bottom)">
          <ChatList />
        </div>
      </section>
      <section hidden={atList()} class="flex min-w-0 flex-1 flex-col">
        <Loading fallback={<LoadingState label="Loading Chat" />}>
          <Open />
        </Loading>
      </section>
    </div>
  );
}
