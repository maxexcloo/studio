import { useNavigate } from "@solidjs/router";
import { ArrowDown, Ellipsis, MessageSquarePlus, PanelLeft } from "lucide";
import { createEffect, createSignal, Loading, onSettled, Show } from "solid-js";

import { useChat, useChatModels } from "../../queries/chat";
import { reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { scrollers, showConversations } from "../shell/pages";
import { Composer, type Failure } from "./composer";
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
    atEnd = true,
    seen = "";
  const toEnd = () => {
    scroller.scrollTop = scroller.scrollHeight;
  };
  const firstUnread = () =>
    scroller.querySelector<HTMLElement>(`[data-message="${unread()?.first}"]`);
  // The pill goes once the first new message has scrolled into view.
  const seenUnread = () => {
    const el = firstUnread();
    if (!el) return;
    const { top } = el.getBoundingClientRect(),
      view = scroller.getBoundingClientRect();
    if (top >= view.top && top < view.bottom) dismiss();
  };
  createEffect(unread, () => void requestAnimationFrame(seenUnread));
  const size = () => `${scroller.scrollHeight}x${scroller.clientHeight}`;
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
    const follow = new ResizeObserver(() => {
      seen = size();
      if (atEnd) toEnd();
      seenUnread();
    });
    follow.observe(content);
    follow.observe(scroller);
    return () => follow.disconnect();
  });
  const sent = () => {
    atEnd = true;
    setAway(false);
    toEnd();
  };
  // A scroll that follows a resize is the browser clamping to it, not the reader leaving the end.
  const onScroll = () => {
    if (size() !== seen) return;
    atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    setAway(!atEnd);
    seenUnread();
  };
  return (
    <div class="flex min-w-0 flex-1 flex-col">
      <Page width="reading" class="flex h-12 shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          label="Chats"
          class="-ml-2 md:hidden"
          onClick={() => showConversations(true)}
        >
          <Icon of={PanelLeft} />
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
          onScroll={onScroll}
          class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
        >
          <Page width="reading" class="flex flex-1 flex-col">
            <div ref={content} class="flex flex-1 flex-col space-y-4 py-3">
              <Show
                when={props.id !== "new"}
                fallback={<Empty>Ask anything, or describe an image to make.</Empty>}
              >
                <Loading fallback={<LoadingState label="Loading Chat" />}>
                  <Messages id={props.id} />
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
            <button
              type="button"
              class="absolute top-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm shadow-(--overlay-shadow) hover:bg-default"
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
            </button>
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
