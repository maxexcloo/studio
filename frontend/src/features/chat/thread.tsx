import { useNavigate } from "@solidjs/router";
import { ArrowDown, ArrowLeft, Ellipsis, MessageSquarePlus } from "lucide";
import { createEffect, createSignal, Loading, onSettled, Show } from "solid-js";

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
  let scroller!: HTMLDivElement,
    content!: HTMLDivElement,
    end!: HTMLDivElement,
    atEnd = true;
  const toEnd = () => {
    scroller.scrollTop = scroller.scrollHeight;
  };
  const firstUnread = () =>
    scroller.querySelector<HTMLElement>(`[data-message="${unread()?.first}"]`);
  // The pill goes once the first new message has scrolled into view.
  const seenUnread = () => {
    const el = unread() && firstUnread();
    if (!el) return;
    const { top } = el.getBoundingClientRect(),
      view = scroller.getBoundingClientRect();
    if (top >= view.top && top < view.bottom) dismiss();
  };
  createEffect(unread, () => void requestAnimationFrame(seenUnread));
  createEffect(
    () => props.id,
    () => {
      atEnd = true;
      setAway(false);
      setFailure(undefined);
    },
  );
  onSettled(() => {
    scrollers.set("chat", scroller);
    // Resize observations run before intersection ones in a frame, so a reply growing at the end
    // is followed before the end marker could read as left.
    const follow = new ResizeObserver(() => {
      if (atEnd) toEnd();
      seenUnread();
    });
    follow.observe(content);
    follow.observe(scroller);
    const watch = new IntersectionObserver(
      ([e]) => {
        atEnd = e.isIntersecting;
        setAway(!atEnd);
      },
      { root: scroller, rootMargin: "0px 0px 80px 0px" },
    );
    watch.observe(end);
    return () => {
      follow.disconnect();
      watch.disconnect();
    };
  });
  const sent = () => {
    atEnd = true;
    setAway(false);
    toEnd();
  };
  return (
    <div class="flex min-w-0 flex-1 flex-col">
      <Page width="reading" class="flex h-12 shrink-0 items-center gap-1">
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
          ref={scroller}
          onScroll={seenUnread}
          class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
        >
          <Page width="reading" class="flex flex-1 flex-col">
            <div ref={content} class="flex flex-1 flex-col space-y-4 py-3">
              <Show
                when={props.id !== "new"}
                fallback={<Empty>Ask anything, or describe an image to make.</Empty>}
              >
                <Loading fallback={<LoadingState label="Loading Chat" />}>
                  <Messages id={props.id} scroller={() => scroller} from={unread()?.first} />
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
            <div ref={end} aria-hidden="true" class="h-px shrink-0" />
          </Page>
        </div>
        <Show when={unread()}>
          {(u) => (
            <Button
              variant="secondary"
              size="sm"
              class="absolute top-2 left-1/2 -translate-x-1/2 shadow-md"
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
        <Show when={away()}>
          <Button
            variant="secondary"
            size="sm"
            label="Scroll to Newest"
            class="absolute bottom-2 left-1/2 -translate-x-1/2 shadow-md"
            onClick={() =>
              scroller.scrollTo({
                top: scroller.scrollHeight,
                behavior: reducedMotion.matches ? "auto" : "smooth",
              })
            }
          >
            <Icon of={ArrowDown} />
          </Button>
        </Show>
      </div>
      <Page width="reading">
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
