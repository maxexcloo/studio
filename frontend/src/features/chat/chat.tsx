import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createMemo, Errored, Loading, onSettled, Show } from "solid-js";

import {
  documentScroller,
  holdFixed,
  keepPlace,
  placeOf,
  restoreNow,
  scrollWithWindow,
} from "../../lib/document-scroll";
import { pan } from "../../lib/drag";
import { GAP, strip } from "../../lib/strip";
import { desktop } from "../../lib/viewport";
import { chatItems, useChats, useDeleteChats } from "../../queries/chat";
import { fadeIn } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { LoadingState } from "../../ui/empty";
import { leaving, page, scrollers } from "../shell/pages";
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
  // A tab that slides Chat's list away keeps it showing until it has gone.
  const atList = createMemo<boolean>((was) =>
    page() === "chat"
      ? location.pathname === "/chat" && !handover()
      : leaving()?.page === "chat" && !!was,
  );
  let list!: HTMLElement, thread!: HTMLElement;
  const key = (listed: boolean) => (listed ? "chat:list" : `chat:${shown() ?? "new"}`);
  createEffect(
    () => (page() === "chat" ? key(atList()) : undefined),
    (owner) => {
      if (!owner) return;
      scrollers.set("chat", documentScroller());
      return scrollWithWindow("page", owner);
    },
  );
  let letGo: (() => void) | undefined;
  // The shown pane, then the other, `side` along from it.
  const panes = () => (atList() ? [list, thread] : [thread, list]);
  const side = () => (atList() ? 1 : -1);
  const slider = strip({
    place: (x) => {
      const [from, to] = panes();
      from.style.transform = `translate3d(${x}px, 0, 0)`;
      to.style.transform = `translate3d(${x + side() * (innerWidth + GAP)}px, 0, 0)`;
    },
    rest: (i) => {
      if (!i) return reset();
      keepPlace(key(!atList()), panes()[1].scrollTop);
      if (atList()) return navigate(`/chat/${shown() ?? "new"}`, { replace: true, scroll: false });
      setHandover(undefined);
      navigate("/chat", { replace: true, scroll: false });
    },
  });
  const reset = () => {
    slider.stop();
    letGo?.();
    letGo = undefined;
  };
  /** Brings the other pane in beside the shown one, where it was left or at a chat's newest end. */
  const lift = () => {
    const [from, to] = panes(),
      { top, bottom } = from.getBoundingClientRect();
    from.dataset.slide = to.dataset.slide = "";
    to.scrollTop = placeOf(key(!atList())) ?? (atList() ? to.scrollHeight : 0);
    const undo = [
      holdFixed(from, -top, bottom - innerHeight),
      holdFixed(to, to.scrollTop, -to.scrollTop),
    ];
    letGo = () => {
      for (const u of undo) u();
      for (const p of [from, to]) {
        delete p.dataset.slide;
        p.style.transform = "";
      }
    };
  };
  // The other pane has taken over, or another page has: once every effect has run, in the same frame.
  createEffect(
    () => [atList(), page()] as const,
    ([listed, at], was) =>
      queueMicrotask(() => {
        if (!letGo) {
          // A tap rather than a swipe changed the pane.
          if (was && at === "chat" && was[1] === at && was[0] !== listed) fadeIn(panes()[0]);
          return;
        }
        reset();
        restoreNow();
      }),
  );
  onSettled(() =>
    pan(list.parentElement!, {
      start: () => {
        if (!slider.moving) return !letGo;
        slider.grab();
        return "caught";
      },
      // Only toward the other pane: leftwards from the list, rightwards from a chat. The other way
      // is a swipe between pages (shell/page-swipe.ts).
      take: (dx) => {
        if (Math.sign(dx) === side()) return false;
        lift();
        slider.set(innerWidth, Math.min(0, side()), Math.max(0, side()));
        slider.grab();
        return true;
      },
      move: slider.drag,
      end: slider.release,
      cancel: () => slider.release(0, 0),
    }),
  );
  // The pane out of view is kept drawn beside the shown one, so a drag finds it ready.
  const beside =
    "fixed inset-x-0 top-(--shell-top) bottom-0 overflow-hidden *:[--shell-top:0px] not-data-slide:invisible not-data-slide:[content-visibility:hidden]";
  return (
    <div class="flex min-w-0 flex-1 touch-pan-y">
      <section
        ref={list}
        aria-label="Chats"
        inert={!atList()}
        class={["flex min-w-0 flex-1 flex-col", !atList() && beside]}
      >
        <div class="flex flex-1 flex-col px-3 pt-2 pb-(--safe-bottom)">
          <ChatList />
        </div>
      </section>
      <section
        ref={thread}
        inert={atList()}
        class={["flex min-w-0 flex-1 flex-col", atList() && beside]}
      >
        <Loading fallback={<LoadingState label="Loading Chat" />}>
          <Open />
        </Loading>
      </section>
    </div>
  );
}
