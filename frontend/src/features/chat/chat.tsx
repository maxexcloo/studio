import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createMemo, Loading, Show, untrack } from "solid-js";

import { handover } from "../../app/openers/handover";
import { inSession, listing, trail, trailAt, trailPath } from "../../app/openers/trails";
import { Guard } from "../../app/pages/guard";
import { page, pageOf, pagePlace, scrollers, useChatOn } from "../../app/pages/pages";
import { desktop, wide } from "../../lib/screen/viewport";
import { documentScroller, scrollWithWindow } from "../../lib/scroll/document-scroll";
import { Button } from "../../ui/buttons/button";
import { Confirm } from "../../ui/dialogs/confirm";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { DetailHeader } from "../../ui/pages/sidebar";
import { Session } from "../iterate/session";
import { useSteps } from "../iterate/steps";
import { deleting, setDeleting } from "./conversation/asked";
import { current, setCurrent, setShown } from "./conversation/current";
import { ChatKeys } from "./keys";
import { ChatList } from "./list/list";
import { showIterate } from "./list/shown";
import { ToChats, useToChats } from "./list/to-chats";
import { useRemoveChats } from "./menu/remove";
import { paneSwipe } from "./pane-swipe";
import { Thread } from "./thread/thread";

/** Whether the list takes the place of what is open; a draft handed over opens on its new chat. */
const atList = () => listing() && !handover();

/**
 * Chat: its list of chats and Iterate sessions as a sidebar beside the open one on wide screens; on
 * portrait tablets and phones the list or the open one. A phone's shows one at a time in the page's
 * flow so the window scrolls it (lib/scroll/document-scroll.ts), each keeping its own place. The route
 * picks the pane (`/chat` is the list), and there a sideways swipe moves between the two (`pane-swipe.ts`).
 */
export default function Chat() {
  const chatOn = useChatOn();
  const sessions = useSteps();
  const session = () => inSession() || !chatOn();
  const id = useOpenId();
  useAddress(session, id);
  // Built once a session first opens, then kept, as it was while another page showed.
  const built = createMemo<boolean>((was) => !!was || session());
  createEffect(
    () => (!desktop() && page() === "chat" && atList() ? "chat:list" : undefined),
    (owner) => {
      if (!owner) return;
      scrollers.set("chat", documentScroller());
      return scrollWithWindow("page", owner);
    },
  );
  const navigate = useNavigate();
  const toChats = useToChats();
  let swipe: ReturnType<typeof paneSwipe> | undefined;
  const panes: { chat?: HTMLElement; list?: HTMLElement; session?: HTMLElement } = {};
  createEffect(atList, (_, was) => {
    if (was !== undefined) swipe?.changed();
  });
  createEffect(
    () => page() === "chat",
    (shown) => {
      if (!shown) swipe?.clear();
    },
  );
  const swipes = (el: HTMLDivElement) => {
    swipe = paneSwipe(el, {
      panes: () => ({ list: panes.list, open: untrack(session) ? panes.session : panes.chat }),
      listed: () => untrack(atList),
      key: "chat:list",
      dock: () =>
        untrack(session)
          ? document
              .querySelector("form[aria-label=Composer]")
              ?.closest<HTMLElement>(".composer-dock")
          : undefined,
      go: (toList) =>
        toList
          ? toChats()
          : navigate(untrack(session) ? trailPath(untrack(trail)) : `/chat/${untrack(id)}`, {
              scroll: false,
              state: { fromChats: true },
            }),
    });
  };
  const list = () => (
    <ChatList trails={sessions.trails()} loading={sessions.loading()} chats={chatOn()} />
  );
  return (
    <div ref={swipes} class="flex h-full min-h-0 min-w-0 flex-1 touch-pan-y">
      <Show
        when={desktop()}
        fallback={
          <section
            ref={(el) => (panes.list = el)}
            aria-label="Chats"
            hidden={!atList()}
            class="chat-pane flex min-w-0 flex-1 flex-col"
          >
            <div class="flex flex-1 flex-col px-3 pt-2 pb-(--safe-bottom)">{list()}</div>
          </section>
        }
      >
        <aside
          aria-label="Chats"
          hidden={!wide() && !atList()}
          class="flex min-w-0 flex-1 flex-col p-3 max-lg:animate-view-enter lg:w-80 lg:flex-none lg:border-r lg:border-separator"
        >
          {list()}
        </aside>
      </Show>
      <div
        ref={(el) => (panes.chat = el)}
        hidden={(!wide() && atList()) || session()}
        class="chat-pane flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {/* A chat keeps its place and its draft as another opens, so a session takes its room. */}
        <Show when={!session()}>
          <Loading fallback={<LoadingState label="Loading Chat" />}>
            <Open id={id()} />
          </Loading>
        </Show>
      </div>
      <Show when={built()}>
        <div
          ref={(el) => (panes.session = el)}
          hidden={(!wide() && atList()) || !session()}
          class="chat-pane flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <Session of={sessions} back={<ToChats />} />
        </div>
      </Show>
      <Dialogs />
      <Show when={page() === "chat" && chatOn()}>
        <ChatKeys />
      </Show>
    </div>
  );
}

/** The open chat: a handed-over draft starts a new one; otherwise the one last open, or none yet. */
function useOpenId() {
  // `/chat/<id>` opens that chat, which the page keeps while another page or a session shows.
  const linked = () => {
    const [, p, chat] = pagePlace().split("/");
    return p === "chat" ? chat : undefined;
  };
  createEffect(linked, (chat) => {
    if (chat) setCurrent(chat);
  });
  // A memo, so the thread hears only a change of chat, not every route change that leaves it.
  const id = createMemo(() => (handover() ? "new" : (linked() ?? current() ?? "new")));
  createEffect(id, (chat) => void setShown(chat));
  return id;
}

/**
 * Gives Chat's page the address of what it shows. A bare `/chat` takes that of the chat or session
 * open; where there is no room beside it, it is the list. Iterate's old address is the sessions alone.
 */
function useAddress(session: () => boolean, id: () => string) {
  const location = useLocation();
  const navigate = useNavigate();
  const chatOn = useChatOn();
  createEffect(
    () => {
      const at = location.pathname;
      if (pageOf(at) !== "chat") return;
      if (at.startsWith("/iterate")) {
        if (trailAt(at)) return;
        return { iterate: at === "/iterate", to: wide() ? trailPath(trail()) : "/chat" };
      }
      if (at !== "/chat") return chatOn() ? undefined : { to: "/chat" };
      if (!wide() && !handover()) return;
      return { to: session() ? trailPath(trail()) : `/chat/${id()}` };
    },
    (move) => {
      if (!move) return;
      if (move.iterate) showIterate();
      navigate(move.to, { replace: true, scroll: false });
    },
  );
}

function Open(props: { id: string }) {
  const navigate = useNavigate();
  return (
    <Guard
      what="this chat"
      of={props.id}
      head={
        <div class="contents lg:hidden">
          <DetailHeader width="reading" title="" back={<ToChats />} />
        </div>
      }
      gone={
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
      }
    >
      <Thread id={props.id} />
    </Guard>
  );
}

function Dialogs() {
  const remove = useRemoveChats();
  return (
    <Confirm
      open={deleting()}
      onOpenChange={(open) => !open && setDeleting(undefined)}
      title={
        deleting()?.length === 1
          ? `Delete ${deleting()![0].title}`
          : `Delete ${deleting()?.length} Chats`
      }
      action="Delete"
      danger
      onConfirm={remove}
    >
      {deleting()?.length === 1
        ? "The chat and its messages are"
        : "The chats and their messages are"}{" "}
      deleted. Results {deleting()?.length === 1 ? "it" : "they"} made stay in your gallery.
    </Confirm>
  );
}
