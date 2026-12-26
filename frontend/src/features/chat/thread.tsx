import { useNavigate } from "@solidjs/router";
import { ArrowLeft, Ellipsis } from "lucide";
import { createEffect, createSignal, Loading, onSettled, Show } from "solid-js";

import { leave } from "../../lib/back";
import { documentScroller, ownsWindow, programmaticScroll } from "../../lib/document-scroll";
import { setHandover } from "../../lib/handover";
import { desktop } from "../../lib/viewport";
import { useChat, useChatModels, useChatResults } from "../../queries/chat";
import { fadeIn, motionScale, reducedMotion } from "../../theme/motion";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { NewPill } from "../../ui/new-pill";
import { Page } from "../../ui/page";
import { DetailHeader } from "../../ui/sidebar";
import { scrollers } from "../shell/pages";
import { Failed } from "./bubbles";
import { Composer, type Failure } from "./composer";
import { jump, setJump } from "./current";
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
        view = desktop()
          ? pane.getBoundingClientRect()
          : { top: header?.getBoundingClientRect().bottom ?? 0, bottom: innerHeight };
      if (top >= view.top && top < view.bottom) dismiss();
    });
  };
  createEffect(unread, () => seenUnread());
  const scrolled = () => {
    if (!live() || (!desktop() && programmaticScroll())) return;
    const s = scroller(),
      top = s.scrollTop;
    // Ignore elastic overscroll past either end on iOS so bounce doesn't look like scrolling up.
    if (top < 0 || top + s.clientHeight > s.scrollHeight + 1) return;
    const left = s.scrollHeight - top - s.clientHeight;
    // The very top of a short page is a jump to it, though its end is near too.
    if (left < 80 && (top || left < 1)) atEnd = true;
    // On a desktop a box shrinking after a send grows the pane, which clamps its scroll up.
    else if (top < lastTop && s.clientHeight <= lastHeight && !clamped) atEnd = false;
    lastTop = top;
    lastHeight = s.clientHeight;
    markAway();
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
      if (id === "new" || (id && chat.data?.messages?.length)) fadeIn(content);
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
  // A chat taking the window back goes to its end if it was there, as it may have grown meanwhile.
  createEffect(live, (on) => {
    if (!on || !atEnd) return;
    toEnd();
    requestAnimationFrame(() => requestAnimationFrame(() => atEnd && toEnd()));
  });
  onSettled(() => {
    if (desktop()) scrollers.set("chat", pane);
    addEventListener("scroll", scrolled, { passive: true });
    // A reader who leaves the end, or jumps to the top as earlier rows mount, stays where they went.
    const follow = new ResizeObserver(() => {
      if (atEnd) toEnd();
      else if (live()) markAway();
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
      cancelAnimationFrame(unreadFrame);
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
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <DetailHeader
        ref={(el) => (header = el)}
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
        {/* The sidebar holds New Chat where it shows. */}
        <Show when={props.id !== "new"}>
          <NewChat class="lg:hidden" />
        </Show>
        <Show
          when={conversation()}
          fallback={
            // Holds the menu's place until the chat loads, so New Chat doesn't move aside.
            <Show when={props.id !== "new"}>
              <Button variant="ghost" label="More" class="invisible -mr-2">
                <Icon of={Ellipsis} />
              </Button>
            </Show>
          }
        >
          {(c) => (
            <Menu
              label="Chat Actions"
              trigger={(t) => <MoreButton {...t} class="-mr-2" />}
              items={chatMenu(c(), navigate, projectMenu, false, results.data)}
            />
          )}
        </Show>
      </DetailHeader>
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
      </div>
      {/* Fixed above the keyboard while the thread scrolls with the window (theme/overrides.css). */}
      <div
        ref={box}
        class="composer-dock inset-x-0 z-(--layer-raised) bg-background px-(--dock-inset) md:frosted"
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
