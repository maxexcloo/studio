import { useNavigate } from "@solidjs/router";
import { createEffect, createMemo, createSignal, Loading, onSettled, Show } from "solid-js";

import { page, scrollers } from "../../../app/pages/pages";
import { goingTop } from "../../../lib/gestures/taps";
import { leftAt, onLeave } from "../../../lib/history/left";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { fadeIn, motionScale, reducedMotion } from "../../../lib/screen/motion";
import { desktop } from "../../../lib/screen/viewport";
import { onScrollFrame } from "../../../lib/scroll/scroll-frame";
import { queryClient, ready, reportError } from "../../../queries/client/client";
import { unavailableModels, useChatModels } from "../../../queries/models/assistant";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { Menu, MoreButton } from "../../../ui/menus/menu";
import { NewPill } from "../../../ui/notices/new-pill";
import { Page } from "../../../ui/pages/page";
import { DetailHeader } from "../../../ui/pages/sidebar";
import { Composer } from "../box/composer";
import type { Failure } from "../box/submit";
import { jump, setJump } from "../conversation/asked";
import { loadBackTo } from "../conversation/cache";
import { chatAtList } from "../conversation/current";
import { useShowVersion } from "../conversation/messages";
import { messagesOf, useChat, useChatResults } from "../conversation/queries";
import { isSending } from "../conversation/sending";
import { NewChat } from "../list/new-chat";
import { ToChats } from "../list/to-chats";
import { chatMenu } from "../menu/chat-menu";
import { useProjectMenu } from "../menu/project-menu";
import { useChatLinks } from "../menu/share";
import { Failed } from "../message/bubbles";
import { useUnread } from "../unread/unread";
import { Messages, NEW_CHAT } from "./messages";

/**
 * Where each chat was left partway up: the message at the top of the view, how far below the top it
 * sat, and the newest message then, as a chat with more since opens at its end or first unread.
 */
type Place = { message: number; top: number; newest?: number };
const places = new Map<string, Place>();
onAccountReset(() => places.clear());
const newestOf = (id: string) => messagesOf(id).findLast((m) => !m.queue && !isSending(m))?.id;

/** One conversation: header, messages and the message box. Follows new text only while the end is in view. */
export function Thread(props: { id: string }) {
  const chat = useChat(() => props.id);
  const models = useChatModels();
  const noModels = () =>
    unavailableModels(models) ??
    (models.isSuccess && models.data.length === 0 ? "No Text Models" : undefined);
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
    used = -Infinity,
    pressed = false;
  const pin = () => {
    // Moved mid-press, what is pressed would slip from under the pointer and the tap would be lost.
    if (!live() || pressed) return;
    // Read together, then written once: a scroll that lands where this put it reads nothing more.
    const { clientHeight, scrollHeight } = pane;
    pane.scrollTop = scrollHeight;
    lastTop = Math.max(0, scrollHeight - clientHeight);
    lastHeight = clientHeight;
    lastLeft = 0;
  };
  /** Goes to the end in the next frame, once however often it is asked. */
  let endFrame = 0;
  const toEnd = () => {
    endFrame ||= requestAnimationFrame(() => {
      endFrame = 0;
      if (atEnd) pin();
    });
  };
  // Away from the end, the first message in view stays put as what is above it changes size:
  // earlier messages mount, tiles arrive.
  let anchor: { el: HTMLElement; at: number } | undefined;
  /** Where the open chat is read to, once its reader has scrolled up. */
  let place: Place | undefined;
  const placeOf = (el: HTMLElement) =>
    el.getBoundingClientRect().top - content.getBoundingClientRect().top;
  const mark = () => {
    const rows = content.querySelector('[role="log"]')?.children as
      | HTMLCollectionOf<HTMLElement>
      | undefined;
    if (!rows) return;
    const { top } = pane.getBoundingClientRect();
    let first = 0,
      end = rows.length;
    while (first < end) {
      const middle = (first + end) >> 1;
      if (rows[middle]!.getBoundingClientRect().bottom > top) end = middle;
      else first = middle + 1;
    }
    while (rows[first] && !rows[first]!.dataset.message) first++;
    const el = rows[first];
    anchor = el && { at: placeOf(el), el };
    if (el)
      place = { message: Number(el.dataset.message), top: el.getBoundingClientRect().top - top };
  };
  /** Puts the anchor back where it was; returns how far that scrolled. */
  const hold = () => {
    if (!anchor?.el.isConnected) {
      mark();
      return 0;
    }
    const at = placeOf(anchor.el),
      by = at - anchor.at;
    anchor.at = at;
    // One on the way to the top, or already there, goes on to the start.
    if (!by || goingTop(pane) || pane.scrollTop <= 0) return 0;
    pane.scrollTop += by;
    lastTop = pane.scrollTop;
    return by;
  };
  // A reload partway up, or going back to a chat left there, comes back to the message being read,
  // held there as those around it load until the reader takes over. Read at its end, a chat opens there.
  const reloaded = leftAt<Place & { chat: string }>("chat");
  if (reloaded) places.set(reloaded.chat, reloaded);
  const left = createMemo(() => {
    const at = places.get(props.id);
    return at && (at.newest === undefined || at.newest === newestOf(props.id)) ? at : undefined;
  });
  let returning = false;
  const goBack = () => {
    const to = left();
    if (!to) return;
    const el = pane.querySelector(`[data-message="${to.message}"]`);
    if (el) {
      pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - to.top;
      lastTop = pane.scrollTop;
      lastHeight = pane.clientHeight;
      markAway(lastTop, lastHeight, pane.scrollHeight);
    } else if (
      pane.querySelector("[data-message]") &&
      // Unless the page that holds it is still being read.
      !(chat.isSuccess && (chat.data.nextBefore ?? 0) > to.message)
    ) {
      returning = false;
      atEnd = true;
      pin();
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
  const markAway = (top: number, view: number, full: number) =>
    setAway(!atEnd && full - top - view > view / 2);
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
  // Once a frame, with the offset read for every listener.
  const scrolled = (at: number) => {
    if (!live() || returning || Math.abs(at - lastTop) < 1) return;
    // Messages that mounted since the last frame go above the place read, before it is taken anew.
    const top = atEnd || at < 0 || !anchor ? at : at + hold();
    const s = scroller(),
      { clientHeight: view, scrollHeight: full } = s;
    // Ignore elastic overscroll past either end on iOS so bounce doesn't look like scrolling up.
    if (top < 0 || top + view > full + 1) return;
    const left = full - top - view;
    // The very top of a short page is a jump to it, though its end is near too.
    if (left < 80 && (top || left < 1)) atEnd = true;
    // A card swapping its parts can shrink a short thread for a moment, which clamps it to its top;
    // back at its size, it has no resize to follow, so the end is kept here. A tap to the top, or a
    // press or key just before, is the reader's own.
    else if (
      atEnd &&
      !top &&
      lastLeft < 1 &&
      !goingTop(s) &&
      lastTop < view &&
      performance.now() - used > 1000
    )
      return pin();
    // A box shrinking after a send grows the pane, which clamps its scroll up.
    else if (top < lastTop && view <= lastHeight) atEnd = false;
    lastTop = top;
    lastHeight = view;
    lastLeft = left;
    if (atEnd) anchor = undefined;
    else mark();
    markAway(top, view, full);
    seenUnread();
  };
  createEffect(
    () => props.id,
    (id, was) => {
      if (was && was !== id) {
        if (atEnd) places.delete(was);
        else if (place) places.set(was, { ...place, newest: newestOf(was) });
      }
      place = undefined;
      returning = !!left() && !found();
      atEnd = !returning;
      anchor = undefined;
      setAway(false);
      // A new chat Studio refused comes back here with why.
      setFailure((f) => (f?.chat === id ? f : undefined));
    },
  );
  // Another chat settles in; one just started carries on from New Chat.
  createEffect(
    () => (props.id === "new" || chat.isSuccess ? props.id : undefined),
    (id) => {
      if (id === "new" || (id && chat.data?.messages?.some((m) => !isSending(m)))) fadeIn(content);
    },
  );
  // A search result opens at the message it matched, which flashes once in view.
  const found = () => (jump()?.chat === props.id ? jump()!.message : undefined);
  /** Lets go of a message sought, but not one sought since, in this chat or another. */
  const letGo = (chat: string, message: number) =>
    void setJump((now) => (now?.chat === chat && now.message === message ? undefined : now));
  const shows = (id: number) =>
    chat.isSuccess && !!chat.data.messages?.some((m) => m.id === id && !m.queue);
  // One before what the thread has read, or the message a reload comes back to, is read back to first.
  const unreadPage = (id: number) =>
    chat.isSuccess && chat.data.nextBefore ? id < chat.data.nextBefore : false;
  createEffect(
    () => {
      if (conversation()?.id !== props.id) return undefined;
      const at = found() ?? left()?.message;
      return at && unreadPage(at) ? at : undefined;
    },
    (at) => {
      if (!at) return;
      const { id } = props;
      loadBackTo(queryClient, id, at).catch((error) => {
        // Another chat may show by now.
        if (props.id !== id) return void letGo(id, at);
        if (found() === at) reportError(error);
        letGo(id, at);
        if (!returning) return;
        returning = false;
        atEnd = true;
        toEnd();
      });
    },
  );
  // One in a version the thread isn't showing has the thread switch to it first.
  const showVersion = useShowVersion();
  createEffect(
    () => {
      const id = conversation()?.id === props.id ? found() : undefined;
      return id && !shows(id) && !unreadPage(id) ? id : undefined;
    },
    (messageId) => {
      const { id } = props;
      if (messageId) void showVersion.mutate({ id, messageId }).catch(() => letGo(id, messageId));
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
      const chat = props.id;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el = pane.querySelector<HTMLElement>(`[data-message="${id}"]`);
          el?.scrollIntoView({ block: "center" });
          if (!reducedMotion.matches)
            el?.animate(
              [{ backgroundColor: "var(--accent-soft)" }, { backgroundColor: "transparent" }],
              { duration: 2000 * motionScale(), easing: "ease-out" },
            );
          letGo(chat, id);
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
      } else if (atEnd) pin();
      else if (live()) {
        hold();
        markAway(pane.scrollTop, pane.clientHeight, pane.scrollHeight);
      }
      seenUnread();
    });
    follow.observe(content);
    follow.observe(pane);
    const unscroll = onScrollFrame(pane, scrolled);
    const taken = () => {
      used = performance.now();
      returning = false;
    };
    // The end waits for a press on the thread to finish and its click, which follows, to land.
    let liftFrame = 0;
    const press = (e: PointerEvent) => {
      cancelAnimationFrame(liftFrame);
      pressed = e.button === 0;
    };
    const lift = () => {
      if (!pressed) return;
      liftFrame = requestAnimationFrame(() => {
        pressed = false;
        if (atEnd) toEnd();
      });
    };
    const lifts = ["pointerup", "pointercancel", "contextmenu"];
    content.addEventListener("pointerdown", press);
    for (const type of lifts) addEventListener(type, lift, { capture: true });
    const takes = ["touchstart", "wheel", "keydown", "pointerdown"];
    for (const type of takes) addEventListener(type, taken, { capture: true, passive: true });
    return () => {
      content.removeEventListener("pointerdown", press);
      for (const type of lifts) removeEventListener(type, lift, { capture: true });
      for (const type of takes) removeEventListener(type, taken, { capture: true });
      cancelAnimationFrame(liftFrame);
      cancelAnimationFrame(unreadFrame);
      cancelAnimationFrame(endFrame);
      unscroll();
      follow.disconnect();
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
        back={<ToChats />}
      >
        <Show when={conversation()}>
          {(c) => (
            <Menu
              label="Chat Actions"
              trigger={(t) => <MoreButton {...t} class="lg:-mr-2" />}
              items={chatMenu(c(), navigate, projectMenu, false, ready(results))}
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
          class="pane flex min-h-0 flex-1 flex-col [overflow-anchor:none]"
        >
          <Page width="reading" class="flex flex-1 flex-col">
            <div ref={content} class="flex flex-1 flex-col space-y-4 pt-4 pb-3 md:py-3">
              <Show when={props.id !== "new"} fallback={<Empty>{NEW_CHAT}</Empty>}>
                <Loading fallback={<LoadingState label="Loading Chat" />}>
                  <Messages
                    id={props.id}
                    scroller={() => (live() ? scroller() : undefined)}
                    from={found() ?? left()?.message ?? unread()?.first}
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
              <Show when={failure()?.chat === props.id && failure()}>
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
            noModels={noModels()}
            onFailure={setFailure}
            onSend={sent}
          />
        </div>
      </div>
    </div>
  );
}
