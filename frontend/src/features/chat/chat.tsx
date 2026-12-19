import { useLocation, useNavigate } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  Errored,
  Loading,
  onSettled,
  Show,
} from "solid-js";

import { documentScroller, holdFixed, scrollWithWindow } from "../../lib/document-scroll";
import { drag, flung } from "../../lib/drag";
import { desktop } from "../../lib/viewport";
import { chatItems, useChats, useDeleteChats } from "../../queries/chat";
import { animate, reducedMotion, SLIDE } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { LoadingState } from "../../ui/empty";
import { page, scrollers } from "../shell/pages";
import { current, deleting, setCurrent, setDeleting, setShown, shown } from "./current";
import { ChatKeys } from "./keys";
import { handover, setHandover } from "./links";
import { ChatList } from "./list";
import { selecting, setSelected, setSelecting } from "./selection";
import { Thread } from "./thread";

/** Chat: the list as a sidebar beside the thread on desktop; on phones the list or the thread. */
export default function Chat() {
  return (
    <div class="flex h-full">
      <Show when={desktop()} fallback={<PhonePanes />}>
        <aside aria-label="Chats" class="flex w-80 shrink-0 flex-col border-r border-separator p-3">
          <ChatList />
        </aside>
        <Loading fallback={<LoadingState label="Loading Chat" />}>
          <Open />
        </Loading>
      </Show>
      <Dialogs />
      <Show when={page() === "chat"}>
        <ChatKeys />
      </Show>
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
  // A memo, so the thread hears only a change of chat, not every route change that leaves it.
  const id = createMemo(() =>
    handover() ? "new" : (linked() ?? current() ?? chatItems(chats.data)[0]?.id ?? "new"),
  );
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
  );
}

/**
 * A phone's list and open chat, one showing at a time in the page's flow so the window scrolls it
 * (lib/document-scroll.ts), each keeping its own place. The route picks the pane (`/chat` is the
 * list); a sideways drag slides the other in beside it, and one carried far enough or flicked
 * changes the route.
 */
function PhonePanes() {
  const location = useLocation();
  const navigate = useNavigate();
  const atList = () => location.pathname === "/chat" && !handover();
  // The pane being dragged in, shown beside the current one until the drag settles.
  const [peek, setPeek] = createSignal(false, { ownedWrite: true });
  let list!: HTMLElement, thread!: HTMLElement;
  createEffect(
    () => (page() === "chat" ? (atList() ? "chat:list" : `chat:${shown() ?? "new"}`) : undefined),
    (key) => {
      if (!key) return;
      scrollers.set("chat", documentScroller());
      return scrollWithWindow("page", key);
    },
  );
  onSettled(() => {
    let letGo = () => {};
    const panes = () => (atList() ? [list, thread] : [thread, list]);
    const place = (x: number) => {
      const [from, to] = panes();
      from.style.transform = `translateX(${x}px)`;
      to.style.transform = `translateX(${x + (atList() ? 1 : -1) * innerWidth}px)`;
    };
    const reset = () => {
      for (const p of [list, thread]) p.style.transform = "";
      letGo();
      setPeek(false);
    };
    // Only toward the other pane: leftwards from the list, rightwards from a chat. The other way is
    // a swipe between pages (shell/page-swipe.ts).
    const along = (x: number) => (atList() ? Math.min(0, x) : Math.max(0, x));
    drag(list.parentElement!, {
      start: (e) => e.pointerType === "touch",
      axis: "x",
      take: (d) => {
        if (!along(d.x)) return false;
        const [from] = panes(),
          { top, bottom } = from.getBoundingClientRect();
        letGo = holdFixed(from, -top, bottom - innerHeight);
        return true;
      },
      move: (d) => {
        setPeek(true);
        place(along(d.x));
      },
      end: (d) => {
        const x = along(d.x);
        if (d.axis !== "x" || !flung(x, d.vx, innerWidth / 3)) return reset();
        const to = atList() ? -innerWidth : innerWidth;
        const done = () => {
          reset();
          if (atList())
            return navigate(`/chat/${shown() ?? "new"}`, { replace: true, scroll: false });
          setHandover(undefined);
          navigate("/chat", { replace: true, scroll: false });
        };
        if (reducedMotion.matches) return done();
        const [from, other] = panes();
        const back = atList() ? 1 : -1;
        void animate(
          other,
          { transform: [`translateX(${x + back * innerWidth}px)`, "translateX(0px)"] },
          SLIDE,
        );
        void animate(
          from,
          { transform: [`translateX(${x}px)`, `translateX(${to}px)`] },
          SLIDE,
        ).finished.then(done, reset);
      },
      cancel: reset,
    });
  });
  // The pane sliding in is fixed beside the shown one, a chat showing its newest end.
  const beside = "fixed inset-x-0 top-(--shell-top) bottom-0 overflow-hidden *:[--shell-top:0px]";
  return (
    <div class="flex min-w-0 flex-1 touch-pan-y">
      <section
        ref={list}
        aria-label="Chats"
        hidden={!atList() && !peek()}
        inert={!atList()}
        class={["flex min-w-0 flex-1 flex-col", !atList() && beside]}
      >
        <div class="flex flex-1 flex-col px-3 pt-2 pb-(--safe-bottom)">
          <ChatList />
        </div>
      </section>
      <section
        ref={thread}
        hidden={atList() && !peek()}
        inert={atList()}
        class={["flex min-w-0 flex-1 flex-col", atList() && [beside, "justify-end"]]}
      >
        <Loading fallback={<LoadingState label="Loading Chat" />}>
          <Open />
        </Loading>
      </section>
    </div>
  );
}
