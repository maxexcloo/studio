import { useNavigate } from "@solidjs/router";
import { ArrowDown, ArrowLeft, Ellipsis, MessageSquarePlus } from "lucide";
import { createEffect, createSignal, Loading, onSettled, Show } from "solid-js";

import { documentScroller, ownsWindow } from "../../lib/document-scroll";
import { desktop } from "../../lib/viewport";
import { useChat, useChatModels } from "../../queries/chat";
import { reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { scrollers } from "../shell/pages";
import { Composer, type Failure } from "./composer";
import { setHandover } from "./links";
import { chatMenu, useOpenChat } from "./list";
import { Messages } from "./messages";
import { useUnread } from "./unread";

/** One conversation: header, messages and the message box. Follows new text only while the end is in view. */
export function Thread(props: { id: string }) {
  const chat = useChat(() => props.id);
  const models = useChatModels();
  const noModels = () =>
    models.isError
      ? "Chat models are unavailable."
      : models.isSuccess && models.data.length === 0
        ? "No chat models are available."
        : undefined;
  const conversation = () => (chat.isSuccess ? chat.data.conversation : undefined);
  const [unread, dismiss] = useUnread(
    () => props.id,
    () => (chat.isSuccess ? chat.data : undefined),
  );
  const navigate = useNavigate();
  const openChat = useOpenChat();
  const [failure, setFailure] = createSignal<Failure>();
  // Scrolled up from the newest message, which then shows Scroll to Newest.
  const [away, setAway] = createSignal(false);
  let pane!: HTMLDivElement,
    content!: HTMLDivElement,
    atEnd = true;
  // On a phone the window scrolls the thread (chat.tsx), and only while it shows this chat.
  const scroller = () => (desktop() ? pane : documentScroller());
  const live = () => desktop() || ownsWindow(`chat:${props.id}`);
  const toEnd = () => {
    if (live()) scroller().scrollTop = scroller().scrollHeight;
  };
  const firstUnread = () => pane.querySelector<HTMLElement>(`[data-message="${unread()?.first}"]`);
  // The pill goes once the first new message has scrolled into view.
  const seenUnread = () => {
    const el = live() && unread() && firstUnread();
    if (!el) return;
    const { top } = el.getBoundingClientRect(),
      view = desktop() ? pane.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    if (top >= view.top && top < view.bottom) dismiss();
  };
  createEffect(unread, () => void requestAnimationFrame(seenUnread));
  // Only a person's scroll up leaves the end: a scroll event can arrive after the thread has grown
  // beneath it, and WebKit scrolls the page itself as a focused box grows and shrinks. A scroll to
  // the top leaves it too, as iOS's status-bar tap sends no input. Reaching the end rejoins it.
  let lastTop = 0,
    input = 0;
  const scrolled = () => {
    if (!live()) return;
    const s = scroller(),
      top = s.scrollTop;
    if (s.scrollHeight - top - s.clientHeight < 80) atEnd = true;
    else if (top < lastTop && (top < 80 || performance.now() - input < 1000)) atEnd = false;
    lastTop = top;
    setAway(!atEnd);
    seenUnread();
  };
  createEffect(
    () => props.id,
    () => {
      atEnd = true;
      setAway(false);
      setFailure(undefined);
    },
  );
  // A chat taking the window back goes to its end if it was there, as it may have grown meanwhile.
  createEffect(live, (on) => {
    if (on && atEnd) requestAnimationFrame(() => requestAnimationFrame(toEnd));
  });
  onSettled(() => {
    if (desktop()) scrollers.set("chat", pane);
    addEventListener("scroll", scrolled, { passive: true });
    const touched = () => (input = performance.now());
    for (const type of ["touchmove", "wheel", "keydown"])
      addEventListener(type, touched, { capture: true, passive: true });
    // A reader who leaves the end, or jumps to the top as earlier rows mount, stays where they went.
    const follow = new ResizeObserver(() => {
      if (atEnd) toEnd();
      seenUnread();
    });
    follow.observe(content);
    follow.observe(pane);
    return () => {
      removeEventListener("scroll", scrolled);
      for (const type of ["touchmove", "wheel", "keydown"])
        removeEventListener(type, touched, { capture: true });
      follow.disconnect();
    };
  });
  const sent = () => {
    atEnd = true;
    setAway(false);
    toEnd();
  };
  return (
    <div class="flex min-w-0 flex-1 flex-col">
      <Page
        width="reading"
        class="sticky top-(--shell-top) z-(--layer-raised) flex h-12 shrink-0 items-center gap-1 bg-background"
      >
        <Button
          variant="ghost"
          label="Chats"
          class="-ml-2 md:hidden"
          onClick={() => {
            setHandover(undefined);
            navigate("/chat");
          }}
        >
          <Icon of={ArrowLeft} />
        </Button>
        <h2 class="min-w-0 flex-1 truncate text-center text-base font-medium md:text-left">
          {props.id === "new" ? "New Chat" : (conversation()?.title ?? "")}
        </h2>
        <Show when={conversation()}>
          {(c) => (
            <Menu
              trigger={(t) => (
                <Button {...t} variant="ghost" label="Chat Menu" class="md:-mr-2">
                  <Icon of={Ellipsis} />
                </Button>
              )}
              items={chatMenu(c(), navigate)}
            />
          )}
        </Show>
        <Button
          variant="ghost"
          label="New Chat"
          class="-mr-2 md:hidden"
          onClick={() => openChat("new")}
        >
          <Icon of={MessageSquarePlus} />
        </Button>
      </Page>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={pane}
          onScroll={scrolled}
          class="pane flex min-h-0 flex-1 flex-col [overflow-anchor:none]"
        >
          <Page width="reading" class="flex flex-1 flex-col">
            <div ref={content} class="flex flex-1 flex-col space-y-4 py-3">
              <Show
                when={props.id !== "new"}
                fallback={<Empty>Ask anything, or describe an image to make.</Empty>}
              >
                <Loading fallback={<LoadingState label="Loading Chat" />}>
                  <Messages
                    id={props.id}
                    scroller={() => (live() ? scroller() : undefined)}
                    from={unread()?.first}
                  />
                </Loading>
              </Show>
              <Show when={noModels()}>
                {(m) => (
                  <p role="alert" class="text-center text-sm text-muted">
                    {m()}
                  </p>
                )}
              </Show>
              <Show when={failure()}>
                {(f) => (
                  <div role="alert" class="flex items-center gap-2 text-sm">
                    <span class="flex-1 text-danger">{f().message}</span>
                    <Button variant="secondary" size="sm" onClick={() => f().retry()}>
                      Retry
                    </Button>
                  </div>
                )}
              </Show>
            </div>
          </Page>
        </div>
        <Show when={unread()}>
          {(u) => (
            <Button
              variant="secondary"
              size="sm"
              class="over-pane top-2 left-1/2 -translate-x-1/2 shadow-md"
              onClick={() => {
                firstUnread()?.scrollIntoView({
                  block: "start",
                  behavior: reducedMotion.matches ? "auto" : "smooth",
                });
                dismiss();
              }}
            >
              {u().count} New
              <Icon of={ArrowDown} />
            </Button>
          )}
        </Show>
      </div>
      {/* Held above the keyboard at the bottom while the thread scrolls with the window. */}
      <Page width="reading" class="sticky bottom-(--kb) z-(--layer-raised) bg-background">
        <Show when={away()}>
          <Button
            variant="secondary"
            size="sm"
            label="Scroll to Newest"
            class="absolute bottom-full left-1/2 mb-2 -translate-x-1/2 shadow-md"
            onClick={() =>
              scroller().scrollTo({
                top: scroller().scrollHeight,
                behavior: reducedMotion.matches ? "auto" : "smooth",
              })
            }
          >
            <Icon of={ArrowDown} />
          </Button>
        </Show>
        <Composer
          id={props.id}
          conversation={conversation()}
          onFailure={setFailure}
          onSend={sent}
        />
      </Page>
    </div>
  );
}
