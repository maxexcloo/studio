import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, createSignal, Errored, Loading, onSettled, Show, untrack } from "solid-js";

import { desktop } from "../../lib/viewport";
import { chatItems, useChats, useDeleteChats, useRenameChat } from "../../queries/chat";
import { reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { LoadingState } from "../../ui/empty";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextField } from "../../ui/text-field";
import { scrollers } from "../shell/pages";
import {
  current,
  deleting,
  renaming,
  setCurrent,
  setDeleting,
  setRenaming,
  setShown,
  shown,
} from "./current";
import { handover, setHandover } from "./links";
import { ChatList } from "./list";
import { selecting, setSelected, setSelecting } from "./selection";
import { Thread } from "./thread";

/** Chat: the list as a sidebar beside the thread on desktop; on phones the list and the thread side by side, one showing at a time. */
export default function Chat() {
  return (
    <div class="flex h-full">
      <Show when={desktop()} fallback={<PhonePanes />}>
        <aside aria-label="Chats" class="flex w-72 shrink-0 flex-col border-r border-separator p-3">
          <ChatList />
        </aside>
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
 * A phone's list and open chat as two panes of one scroll-snap strip, so a swipe between them
 * follows the finger and the chat is already there to land on. The route picks the pane (`/chat` is
 * the list) and a swipe that comes to rest on the other changes it; a swipe past either end goes on
 * to the pager, so one forward from the chat reaches the next page.
 */
function PhonePanes() {
  const location = useLocation();
  const navigate = useNavigate();
  const atList = () => location.pathname === "/chat" && !handover();
  const [rest, setRest] = createSignal(untrack(atList) ? 0 : 1);
  let el!: HTMLDivElement, list: HTMLElement | undefined, thread: HTMLElement | undefined;
  // Panes slide when Chat shows, as after a tap on a chat or Back; arriving from another page (its
  // pager section still inert) they are simply in place.
  const seat = (slide: boolean) =>
    el.scrollTo({
      left: (atList() ? 0 : 1) * el.clientWidth,
      behavior: slide && !reducedMotion.matches ? "smooth" : "instant",
    });
  let ready = false;
  createEffect(atList, () => {
    if (ready) seat(!el.closest("[inert]"));
  });
  onSettled(() => {
    seat(false);
    ready = true;
    let touching = false,
      swiping = false,
      frame = 0;
    const settle = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const at = el.scrollLeft / el.clientWidth;
        if (Math.abs(at - Math.round(at)) > 0.01) return;
        const pane = Math.round(at);
        setRest(pane);
        if (touching || !swiping) return;
        swiping = false;
        if ((pane === 0) === atList()) return;
        if (pane === 1)
          return navigate(`/chat/${shown() ?? "new"}`, { replace: true, scroll: false });
        setHandover(undefined);
        navigate("/chat", { replace: true, scroll: false });
      });
    };
    const touch = (e: TouchEvent) => {
      touching = e.touches.length > 0;
      if (touching) swiping = true;
      // A swipe already at rest as the finger lifts brings no further scroll to settle it.
      else settle();
    };
    // The thread registers its scroller as it mounts, even beneath the list, so a tap-to-top is
    // pointed at the pane shown first.
    const point = () => {
      const now = scrollers.get("chat");
      if (now !== list) thread = now;
      const shownPane = rest() === 0 ? list : thread;
      if (shownPane) scrollers.set("chat", shownPane);
    };
    el.addEventListener("scroll", settle, { passive: true });
    for (const type of ["touchstart", "touchend", "touchcancel"] as const)
      el.addEventListener(type, touch, { passive: true });
    document.addEventListener("click", point, { capture: true });
    // Only a width change re-seats the panes; the keyboard changing their height must not.
    let width = el.clientWidth;
    const resize = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      seat(false);
    });
    resize.observe(el);
    return () => {
      document.removeEventListener("click", point, { capture: true });
      resize.disconnect();
    };
  });
  return (
    <div
      ref={el}
      class="flex min-w-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
    >
      <section
        aria-label="Chats"
        class="flex h-full w-full shrink-0 snap-start snap-always flex-col px-3 pt-2 pb-(--safe-bottom)"
        inert={rest() !== 0}
      >
        <ChatList scroller={(s) => scrollers.set("chat", (list = s))} />
      </section>
      <section class="flex h-full w-full shrink-0 snap-start snap-always" inert={rest() !== 1}>
        <Loading fallback={<LoadingState label="Loading Chat" />}>
          <Open />
        </Loading>
      </section>
    </div>
  );
}
