import { useNavigate } from "@solidjs/router";
import { ArrowLeft } from "lucide";
import { createEffect, createSignal, Loading, onSettled, Show } from "solid-js";

import { leave } from "../../lib/back";
import { setHandover } from "../../lib/handover";
import { leftAt, onLeave } from "../../lib/left";
import { goingTop } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { useChatModels } from "../../queries/assistant";
import { useChat, useChatResults, useShowVersion } from "../../queries/chat";
import { fadeIn, motionScale, reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { NewPill } from "../../ui/new-pill";
import { Page } from "../../ui/page";
import { DetailHeader } from "../../ui/sidebar";
import { page, scrollers } from "../shell/pages";
import { Failed } from "./bubbles";
import { Composer, type Failure } from "./composer";
import { chatAtList, jump, setJump } from "./current";
import { Messages, NEW_CHAT } from "./messages";
import { NewChat } from "./new-chat";
import { useProjectMenu } from "./project-menu";
import { chatMenu } from "./rows";
import { useChatLinks } from "./share";
import { useUnread } from "./unread";

/** One conversation: header, messages and the message box. Follows new text only while the end is in view. */
export function Thread(props: { id: string }) {
  const chat = useChat(() => props.id);
  const models = useChatModels();
  const noModels = () =>
    models.isError
      ? "Chat models are unavailable."
      : models.isSuccess && models.data.length === 0
        ? "No Text Models"
        : undefined;
  const conversation = () => (chat.isSuccess ? chat.data.conversation : undefined);
  const [unread, dismiss] = useUnread(
    () => props.id,
    () => (chat.isSuccess ? chat.data : undefined),
  );
  const navigate = useNavigate();
  const results = useChatResults(() => props.id);
  const projectMenu = useProjectMenu();
  useChatLinks();
  const [failure, setFailure] = createSignal<Failure>();
  // Scrolled well up from the newest message, which then shows Newest. Within half a screen of the
  // end the pill would only cover the last of what is being read.
  const [away, setAway] = createSignal(false);
  let pane!: HTMLDivElement,
    content!: HTMLDivElement,
    atEnd = true;
  // The thread always scrolls its own pane so the header and message box stay anchored to the viewport.
  const scroller = () => pane;
  const live = () => desktop() || (page() === "chat" && !chatAtList());
  // Only a scroll up leaves the end, as a scroll event can arrive after the thread has grown
  // beneath it. Reaching the end rejoins it.
  let lastTop = 0,
    lastHeight = 0,
    lastLeft = 0,
    changed = -Infinity;
  const toEnd = () => {
    if (!live()) return;
    const s = scroller();
    s.scrollTop = s.scrollHeight;
    lastTop = s.scrollTop;
    lastHeight = s.clientHeight;
    lastLeft = 0;
  };
  // A reload partway up comes back to the message being read, held there as those around it load
  // until the reader takes over. Read at its end, a chat opens there as any other.
  const left = leftAt<{ chat: string; message: number; top: number }>("chat");
  let returning = false;
  const goBack = () => {
    const el = pane.querySelector(`[data-message="${left!.message}"]`);
    if (el) {
      pane.scrollTop +=
        el.getBoundingClientRect().top - pane.getBoundingClientRect().top - left!.top;
      lastTop = pane.scrollTop;
      lastHeight = pane.clientHeight;
      markAway();
    } else if (pane.querySelector("[data-message]")) {
      returning = false;
      atEnd = true;
      toEnd();
    }
  };
  onSettled(() =>
    onLeave("chat", () => {
      if (atEnd || !live()) return;
      const { top } = pane.getBoundingClientRect();
      const el = [...pane.querySelectorAll<HTMLElement>("[data-message]")].find(
        (m) => m.getBoundingClientRect().bottom > top,
      );
      return (
        el && {
          chat: props.id,
          message: Number(el.dataset.message),
          top: el.getBoundingClientRect().top - top,
        }
      );
    }),
  );
  const markAway = () => {
    const s = scroller();
    setAway(!atEnd && s.scrollHeight - s.scrollTop - s.clientHeight > s.clientHeight / 2);
  };
  const firstUnread = () => pane.querySelector<HTMLElement>(`[data-message="${unread()?.first}"]`);
  // The pill goes once the first new message has scrolled into view; coalesced per frame so scroll
  // events never force synchronous getBoundingClientRect layout reads at 120 Hz.
  let unreadFrame = 0;
  const seenUnread = () => {
    if (!unread() || !live()) return;
    if (unreadFrame) return;
    unreadFrame = requestAnimationFrame(() => {
      unreadFrame = 0;
      const el = live() && unread() && firstUnread();
      if (!el) return;
      const { top } = el.getBoundingClientRect(),
        view = pane.getBoundingClientRect();
      if (top >= view.top && top < view.bottom) dismiss();
    });
  };
  createEffect(unread, () => seenUnread());
  const scrolled = () => {
    if (!live() || returning) return;
    const s = scroller(),
      top = s.scrollTop;
    // Ignore elastic overscroll past either end on iOS so bounce doesn't look like scrolling up.
    if (top < 0 || top + s.clientHeight > s.scrollHeight + 1) return;
    const left = s.scrollHeight - top - s.clientHeight;
    // The very top of a short page is a jump to it, though its end is near too.
    if (left < 80 && (top || left < 1)) atEnd = true;
    // A card swapping its parts can shrink a short thread for a moment, which clamps it to its top;
    // back at its size, it has no resize to follow, so the end is kept here. A tap to the top, or a
    // drag there, which passes through the places between, is the reader's own.
    else if (
      atEnd &&
      !top &&
      lastLeft < 1 &&
      !goingTop(s) &&
      lastTop < s.clientHeight &&
      performance.now() - changed < 100
    )
      return toEnd();
    // A box shrinking after a send grows the pane, which clamps its scroll up.
    else if (top < lastTop && s.clientHeight <= lastHeight) atEnd = false;
    lastTop = top;
    lastHeight = s.clientHeight;
    lastLeft = left;
    markAway();
    seenUnread();
  };
  createEffect(
    () => props.id,
    (id, was) => {
      returning = !was && id === left?.chat;
      atEnd = !returning;
      setAway(false);
      setFailure(undefined);
    },
  );
  // Another chat settles in; one just started carries on from New Chat.
  createEffect(
    () => (props.id === "new" || chat.isSuccess ? props.id : undefined),
    (id) => {
      if (id === "new" || (id && chat.data?.messages?.length)) fadeIn(content);
    },
  );
  // A search result opens at the message it matched, which flashes once in view.
  const found = () => (jump()?.chat === props.id ? jump()!.message : undefined);
  const shows = (id: number) =>
    chat.isSuccess && !!chat.data.messages?.some((m) => m.id === id && !m.queue);
  // One in a version the thread isn't showing has the thread switch to it first.
  const showVersion = useShowVersion();
  createEffect(
    () => {
      const id = conversation()?.id === props.id ? found() : undefined;
      return id && !shows(id) ? id : undefined;
    },
    (messageId) => {
      if (messageId)
        void showVersion.mutate({ id: props.id, messageId }).catch(() => setJump(undefined));
    },
  );
  createEffect(
    // On a phone the window scrolls the thread only once it shows it.
    () => {
      const id = live() ? found() : undefined;
      return id && shows(id) ? id : undefined;
    },
    (id) => {
      if (!id) return;
      atEnd = false;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el = pane.querySelector<HTMLElement>(`[data-message="${id}"]`);
          el?.scrollIntoView({ block: "center" });
          if (!reducedMotion.matches)
            el?.animate(
              [{ backgroundColor: "var(--accent-soft)" }, { backgroundColor: "transparent" }],
              { duration: 2000 * motionScale(), easing: "ease-out" },
            );
          setJump(undefined);
        }),
      );
    },
  );
  // Register the thread pane as Chat's scroller while it is visible (tap-to-top and status-bar tap).
  createEffect(live, (on) => {
    if (!on) return;
    if (pane) scrollers.set("chat", pane);
    if (!atEnd) return;
    toEnd();
    requestAnimationFrame(() => requestAnimationFrame(() => atEnd && toEnd()));
  });
  onSettled(() => {
    if (live()) scrollers.set("chat", pane);
    // A reader who leaves the end, or jumps to the top as earlier rows mount, stays where they went.
    const follow = new ResizeObserver(() => {
      if (returning) {
        if (live()) goBack();
      } else if (atEnd) toEnd();
      else if (live()) markAway();
      seenUnread();
    });
    follow.observe(content);
    follow.observe(pane);
    const changes = new MutationObserver(() => (changed = performance.now()));
    changes.observe(content, { childList: true, subtree: true });
    const taken = () => (returning = false);
    const takes = ["touchstart", "wheel", "keydown", "pointerdown"];
    for (const type of takes) addEventListener(type, taken, { capture: true, passive: true });
    return () => {
      for (const type of takes) removeEventListener(type, taken, { capture: true });
      cancelAnimationFrame(unreadFrame);
      follow.disconnect();
      changes.disconnect();
    };
  });
  const sent = () => {
    atEnd = true;
    setAway(false);
    toEnd();
  };
  return (
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <DetailHeader
        width="reading"
        title={props.id === "new" ? "New Chat" : (conversation()?.title ?? "")}
        back={
          <Button
            variant="ghost"
            class="-ml-3 shrink-0 lg:hidden"
            onClick={() => {
              setHandover(undefined);
              leave(() => navigate("/chat", { replace: true, scroll: false }), "fromChats");
            }}
          >
            <Icon of={ArrowLeft} />
            Chats
          </Button>
        }
      >
        <Show when={conversation()}>
          {(c) => (
            <Menu
              label="Chat Actions"
              trigger={(t) => <MoreButton {...t} class="lg:-mr-2" />}
              items={chatMenu(c(), navigate, projectMenu, false, results.data)}
            />
          )}
        </Show>
        {/* The sidebar holds New Chat where it shows. */}
        <Show when={props.id !== "new"}>
          <NewChat class="-mr-2 lg:hidden" />
        </Show>
      </DetailHeader>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={pane}
          data-anchored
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
                    from={found() ?? (props.id === left?.chat ? left.message : unread()?.first)}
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
      </div>
      {/* Anchored at the bottom of the flex column so the box stays put above the keyboard. */}
      <div
        data-anchored
        class="page-bar composer-dock inset-x-0 z-(--layer-raised) shrink-0 bg-background px-(--dock-inset) md:frosted"
      >
        <div class="relative mx-auto max-w-(--composer-width)">
          {/* Over the thread's foot; its transform holds the pill there even as the window scrolls the thread. */}
          <Show when={unread()}>
            {(u) => (
              <div class="pointer-events-none absolute inset-x-0 bottom-full h-16 transform-gpu *:pointer-events-auto">
                <NewPill
                  direction="down"
                  count={u().count}
                  onClick={() => {
                    firstUnread()?.scrollIntoView({
                      block: "start",
                      behavior: reducedMotion.matches ? "auto" : "smooth",
                    });
                    dismiss();
                  }}
                />
              </div>
            )}
          </Show>
          <Show when={away() && !unread()}>
            <div class="pointer-events-none absolute inset-x-0 bottom-full h-16 transform-gpu *:pointer-events-auto">
              <NewPill
                direction="down"
                label="Newest"
                onClick={() => {
                  atEnd = true;
                  setAway(false);
                  scroller().scrollTo({
                    top: scroller().scrollHeight,
                    behavior: reducedMotion.matches ? "auto" : "smooth",
                  });
                }}
              />
            </div>
          </Show>
          <Composer
            id={props.id}
            conversation={conversation()}
            onFailure={setFailure}
            onSend={sent}
          />
        </div>
      </div>
    </div>
  );
}
