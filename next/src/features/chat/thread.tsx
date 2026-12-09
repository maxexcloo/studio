import { useNavigate } from "@solidjs/router";
import { Ellipsis, MessageSquarePlus, PanelLeft } from "lucide";
import { createSignal, Loading, onSettled, Show } from "solid-js";
import type { ChatConversation } from "studio-web/types";

import { Button } from "../../ui/button";
import { Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { scrollers, showConversations } from "../shell/pages";
import { Composer, type Failure } from "./composer";
import { chatMenu, openChat } from "./list";
import { Messages } from "./messages";

/** One conversation: header, messages and the message box. Follows new text only while the end is in view. */
export function Thread(props: { id: string; conversation?: ChatConversation }) {
  const navigate = useNavigate();
  const [failure, setFailure] = createSignal<Failure>();
  let scroller!: HTMLDivElement,
    content!: HTMLDivElement,
    atEnd = true;
  onSettled(() => {
    scrollers.set("chat", scroller);
    const follow = new ResizeObserver(() => {
      if (atEnd) scroller.scrollTop = scroller.scrollHeight;
    });
    follow.observe(content);
    return () => follow.disconnect();
  });
  const onScroll = () =>
    (atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80);
  return (
    <div class="flex min-w-0 flex-1 flex-col">
      <div class="flex h-12 shrink-0 items-center gap-1 px-1 md:px-0">
        <Button
          variant="ghost"
          label="Chats"
          class="md:hidden"
          onClick={() => showConversations(true)}
        >
          <Icon of={PanelLeft} />
        </Button>
        <h2 class="min-w-0 flex-1 truncate text-center text-base font-medium md:text-left">
          {props.conversation?.title ?? "New Chat"}
        </h2>
        <Show when={props.conversation}>
          {(c) => (
            <Menu
              trigger={(t) => (
                <Button {...t} variant="ghost" label="Chat Menu">
                  <Icon of={Ellipsis} />
                </Button>
              )}
              items={chatMenu(c(), navigate)}
            />
          )}
        </Show>
        <Button variant="ghost" label="New Chat" class="md:hidden" onClick={() => openChat("new")}>
          <Icon of={MessageSquarePlus} />
        </Button>
      </div>
      <div
        ref={scroller}
        onScroll={onScroll}
        class="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 md:px-0"
      >
        <div ref={content} class="mx-auto max-w-3xl space-y-5 py-3">
          <Show
            when={props.id !== "new"}
            fallback={
              <p class="py-20 text-center text-sm text-muted">
                Ask anything, or describe an image to make.
              </p>
            }
          >
            <Loading fallback={<Busy label="Loading Chat" />}>
              <Messages id={props.id} />
            </Loading>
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
      </div>
      <div class="mx-auto w-full max-w-3xl px-3 md:px-0">
        <Composer id={props.id} conversation={props.conversation} onFailure={setFailure} />
      </div>
    </div>
  );
}
