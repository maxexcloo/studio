import { useNavigate } from "@solidjs/router";
import { ArrowDown, ArrowLeft, Ellipsis } from "lucide";
import { createEffect, createSignal, Loading, onSettled, Show } from "solid-js";

import { documentScroller, ownsWindow } from "../../lib/document-scroll";
import { desktop } from "../../lib/viewport";
import { useChat, useChatModels, useChatResults } from "../../queries/chat";
import { reducedMotion, viewEnter } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { scrollers } from "../shell/pages";
import { Failed } from "./bubbles";
import { Composer, type Failure } from "./composer";
import { jump, setJump } from "./current";
import { setHandover } from "./links";
import { Messages, NEW_CHAT } from "./messages";
import { NewChat } from "./new-chat";
import { chatMenu } from "./rows";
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
  const results = useChatResults(() => props.id);
  const [failure, setFailure] = createSignal<Failure>();
  // Scrolled up from the newest message, which then shows Scroll to Newest.
  const [away, setAway] = createSignal(false, { ownedWrite: true });
  let pane!: HTMLDivElement,
    header!: HTMLDivElement,
    box!: HTMLDivElement,
    content!: HTMLDivElement,
    atEnd = true;
  // On a phone the window scrolls the thread (chat.tsx), and only while it shows this chat.
  const scroller = () => (desktop() ? pane : documentScroller());
  const live = () => desktop() || ownsWindow(`chat:${props.id}`);
  // Only a scroll up leaves the end, as a scroll event can arrive after the thread has grown
  // beneath it. Reaching the end rejoins it.
  let lastTop = 0,
    lastHeight = 0,
    clamped = false;
  const toEnd = () => {
    if (!live()) return;
    const s = scroller();
    s.scrollTop = s.scrollHeight;
    lastTop = s.scrollTop;
    lastHeight = s.clientHeight;
  };
  const firstUnread = () => pane.querySelector<HTMLElement>(`[data-message="${unread()?.first}"]`);
  // The pill goes once the first new message has scrolled into view.
  const seenUnread = () => {
    const el = live() && unread() && firstUnread();
    if (!el) return;
    const { top } = el.getBoundingClientRect(),
      view = desktop()
        ? pane.getBoundingClientRect()
        : { top: header?.getBoundingClientRect().bottom ?? 0, bottom: innerHeight };
    if (top >= view.top && top < view.bottom) dismiss();
  };
  createEffect(unread, () => void requestAnimationFrame(seenUnread));
  const scrolled = () => {
    if (!live()) return;
    const s = scroller(),
      top = s.scrollTop;
    // Ignore elastic overscroll past either end on iOS so bounce doesn't look like scrolling up.
    if (top < 0 || top + s.clientHeight > s.scrollHeight) return;
    if (s.scrollHeight - top - s.clientHeight < 80) atEnd = true;
    // On a desktop a box shrinking after a send grows the pane, which clamps its scroll up.
    else if (top < lastTop && s.clientHeight <= lastHeight && !clamped) atEnd = false;
    lastTop = top;
    lastHeight = s.clientHeight;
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
  // Another chat settles in; one just started carries on from New Chat.
  createEffect(
    () => (props.id === "new" || chat.isSuccess ? props.id : undefined),
    (id) => {
      if (id === "new" || (id && chat.data?.messages?.length)) viewEnter(content);
    },
  );
  // A search result opens at the message it matched, which flashes once in view.
  const found = () => (jump()?.chat === props.id ? jump()!.message : undefined);
  createEffect(
    // On a phone the window scrolls the thread only once it shows it.
    () => (chat.isSuccess && live() ? found() : undefined),
    (id) => {
      if (!id) return;
      atEnd = false;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el = pane.querySelector<HTMLElement>(`[data-message="${id}"]`);
          el?.scrollIntoView({ block: "center" });
          el?.animate(
            [{ backgroundColor: "var(--accent-soft)" }, { backgroundColor: "transparent" }],
            { duration: 2000, easing: "ease-out" },
          );
          setJump(undefined);
        }),
      );
    },
  );
  // A chat taking the window back goes to its end if it was there, as it may have grown meanwhile.
  createEffect(live, (on) => {
    if (on && atEnd) requestAnimationFrame(() => requestAnimationFrame(toEnd));
  });
  onSettled(() => {
    if (desktop()) scrollers.set("chat", pane);
    addEventListener("scroll", scrolled, { passive: true });
    // A reader who leaves the end, or jumps to the top as earlier rows mount, stays where they went.
    const follow = new ResizeObserver(() => {
      if (atEnd) toEnd();
      seenUnread();
    });
    follow.observe(content);
    follow.observe(pane);
    // On a phone the box is fixed over the window's foot, so the thread clears its height itself.
    // A box shrinking after a send shortens the page, and the scroll up it clamps to isn't a reader's.
    const clear = new ResizeObserver(() => {
      const pad = desktop() ? "" : `${box.offsetHeight}px`;
      if (atEnd && parseFloat(pad) < parseFloat(pane.style.paddingBottom)) {
        clamped = true;
        requestAnimationFrame(() => requestAnimationFrame(() => (clamped = false)));
      }
      pane.style.paddingBottom = pad;
      if (atEnd) toEnd();
    });
    clear.observe(box);
    return () => {
      removeEventListener("scroll", scrolled);
      follow.disconnect();
      clear.disconnect();
    };
  });
  const sent = () => {
    atEnd = true;
    setAway(false);
    toEnd();
  };
  return (
    <div class="flex min-w-0 flex-1 flex-col">
      <div
        ref={header}
        class="sticky top-(--shell-top) z-(--layer-raised) shrink-0 bg-(--surface-translucent) backdrop-blur-(--blur-surface) backdrop-saturate-150"
      >
        <Page width="reading" class="flex h-12 items-center gap-1">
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
          <h2 class="min-w-0 flex-1 truncate text-base font-medium">
            {props.id === "new" ? "New Chat" : (conversation()?.title ?? "")}
          </h2>
          <Show when={props.id !== "new"}>
            <NewChat class={conversation() ? undefined : "-mr-2"} />
          </Show>
          <Show when={conversation()}>
            {(c) => (
              <Menu
                trigger={(t) => (
                  <Button {...t} variant="ghost" label="Chat Menu" class="-mr-2">
                    <Icon of={Ellipsis} />
                  </Button>
                )}
                items={chatMenu(c(), navigate, false, results.data)}
              />
            )}
          </Show>
        </Page>
      </div>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={pane}
          onScroll={scrolled}
          class="pane flex min-h-0 flex-1 flex-col [overflow-anchor:none]"
        >
          <Page width="reading" class="flex flex-1 flex-col">
            <div ref={content} class="flex flex-1 flex-col space-y-4 pt-4 pb-3 md:py-3">
              <Show when={props.id !== "new"} fallback={<Empty>{NEW_CHAT}</Empty>}>
                <Loading fallback={<LoadingState label="Loading Chat" />}>
                  <Messages
                    id={props.id}
                    scroller={() => (live() ? scroller() : undefined)}
                    from={found() ?? unread()?.first}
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
                {(f) => <Failed error={f().message} onRetry={f().retry} />}
              </Show>
            </div>
          </Page>
        </div>
        <Show when={unread()}>
          {(u) => (
            <Button
              variant="secondary"
              size="sm"
              class="over-pane animate-rise top-14 left-1/2 -translate-x-1/2 shadow-md md:top-2"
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
      {/* Fixed above the keyboard while the thread scrolls with the window (theme/overrides.css). */}
      <div
        ref={box}
        class="composer-dock inset-x-0 z-(--layer-raised) bg-(--surface-translucent) backdrop-blur-(--blur-surface) backdrop-saturate-150"
      >
        <Page width="reading" class="relative">
          <Show when={away()}>
            <Button
              variant="secondary"
              size="sm"
              label="Scroll to Newest"
              class="absolute bottom-full left-1/2 mb-2 animate-rise -translate-x-1/2 shadow-md"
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
    </div>
  );
}
