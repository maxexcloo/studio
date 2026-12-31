import { useNavigate } from "@solidjs/router";
import { IterationCw, MessageSquare } from "lucide";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import { inSession, trail, trailPath } from "../../../app/openers/trails";
import { follow } from "../../../lib/history/link";
import { desktop } from "../../../lib/screen/viewport";
import { count, dayLabel, timeLabel } from "../../../lib/values/format";
import { Tick } from "../../../ui/bars/selection-bar";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { ContextMenu } from "../../../ui/menus/context-menu";
import { Menu, type MenuItem, MoreButton } from "../../../ui/menus/menu";
import { More } from "../../../ui/pages/load-more";
import type { Trail } from "../../iterate/steps";
import { useOpenTrail, useTrailMenu } from "../../iterate/trail-menu";
import { setJump } from "../conversation/asked";
import { current } from "../conversation/current";
import { useOpenChat } from "../conversation/open-chat";
import { chatItems, type useChats } from "../conversation/queries";
import {
  chatMenu,
  selected,
  selecting,
  setSelected,
  setSelecting,
  toggleSelected,
} from "../menu/chat-menu";
import { useProjectMenu } from "../menu/project-menu";
import { useChatLinks } from "../menu/share";
import { menuOpen } from "../results/menu-open";
import { useIsUnread } from "../unread/unread";
import { type Entry, ofChat, ofTrail, together } from "./entries";

/** How many rows show at first, once the list has drawn, and how many more each reach for its end adds. */
const SCREENFUL = 50;

/** Today's time, else the day. */
const when = (t: number) => (dayLabel(t) === "Today" ? timeLabel(t) : dayLabel(t));

/** A message's first line as plain text, for its chat's row. */
const firstLine = (text = "") =>
  text
    .split("\n")
    .map((line) =>
      line
        .replace(/^[#>*\-\s]+/, "")
        .replace(/[*`]/g, "")
        .trim(),
    )
    .find(Boolean) ?? "";

/**
 * The rows, under Pinned, then Today, Yesterday, Previous 7 Days and Earlier when latest change
 * first; a row's menu opens from a right-click, a hold or, but on phones, its ⋯. `chats` is unset
 * where only sessions are listed, and `filtered` says a search or filters are in use.
 */
export function Rows(props: {
  chats?: ReturnType<typeof useChats>;
  trails: Trail[];
  loading: boolean;
  sort: string;
  filtered: boolean;
  empty: string;
}) {
  const navigate = useNavigate();
  const openChat = useOpenChat(),
    openTrail = useOpenTrail();
  const isUnread = useIsUnread();
  // Read ahead, so a menu opens with the chat's public link known.
  useChatLinks();
  // A screenful of rows renders with the list and the rest just after its first frame, so Chat opens at once.
  const [limit, setLimit] = createSignal(15);
  onSettled(() => {
    let timer = 0;
    const frame = requestAnimationFrame(
      () => (timer = window.setTimeout(() => setLimit(SCREENFUL))),
    );
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  });
  const entries = createMemo(() =>
    together(
      props.chats ? chatItems(props.chats.data).map(ofChat) : [],
      props.trails.map(ofTrail),
      props.sort,
      !!props.chats?.hasNextPage,
    ),
  );
  const rows = () => entries().slice(0, limit());
  // Shows more of what is here before asking Studio for more chats.
  const pages = {
    get hasNextPage() {
      return entries().length > limit() || !!props.chats?.hasNextPage;
    },
    get isFetchingNextPage() {
      return entries().length <= limit() && !!props.chats?.isFetchingNextPage;
    },
    get isFetchNextPageError() {
      return entries().length <= limit() && !!props.chats?.isFetchNextPageError;
    },
    fetchNextPage: () => {
      if (entries().length <= limit()) void props.chats?.fetchNextPage();
      setLimit((n) => n + SCREENFUL);
    },
  };
  const groups = createMemo(() => {
    const now = new Date();
    const start = (daysAgo: number) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
    const pinned: Entry[] = [],
      today: Entry[] = [],
      yesterday: Entry[] = [],
      week: Entry[] = [],
      earlier: Entry[] = [];
    for (const e of rows()) {
      if (e.pinned) pinned.push(e);
      else if (props.sort) earlier.push(e);
      else if (e.at >= start(0)) today.push(e);
      else if (e.at >= start(1)) yesterday.push(e);
      else if (e.at >= start(7)) week.push(e);
      else earlier.push(e);
    }
    return [
      { label: "Pinned", items: pinned },
      { label: "Today", items: today },
      // Under its own heading a row needn't say Yesterday again.
      { label: "Yesterday", items: yesterday, timed: true },
      { label: "Previous 7 Days", items: week },
      { label: props.sort ? "" : "Earlier", items: earlier },
    ].filter((g) => g.items.length);
  });
  const [menuFor, setMenuFor] = createSignal<string>();
  const projectMenu = useProjectMenu();
  const trailMenu = useTrailMenu();
  const menu = (e: Entry): MenuItem[] =>
    e.chat
      ? chatMenu(e.chat, navigate, projectMenu, true)
      : trailMenu(e.trail, () => {
          setSelected(new Set([e.id]));
          setSelecting(true);
        });
  const open = (e: Entry) => {
    if (selecting()) return toggleSelected(e.id);
    if (e.trail) return openTrail(trailPath(e.id));
    const { match } = e.chat;
    setJump(match && { chat: e.id, message: match.messageId });
    openChat(e.id);
  };
  const held = () => entries().find((e) => e.id === menuFor());
  return (
    <>
      <ContextMenu
        class="flex flex-1 flex-col"
        items={() => (held() && !selecting() ? menu(held()!) : [])}
      >
        <div
          class="flex flex-1 flex-col no-callout"
          onContextMenu={(e) => {
            const id = (e.target as HTMLElement).closest<HTMLElement>(
              "[data-chat],[data-trail]",
            )?.dataset;
            if (!id || selecting()) return e.preventDefault();
            setMenuFor(id.chat ?? id.trail);
          }}
        >
          <For
            each={groups()}
            keyed={(g) => g.label}
            fallback={
              props.loading ? (
                <LoadingState label="Loading Chats" />
              ) : (
                <Empty>{props.filtered ? "No Matches" : props.empty}</Empty>
              )
            }
          >
            {(g) => (
              <section aria-label={g().label || undefined}>
                <Show when={g().label}>
                  <h3 class="px-2 pt-4 pb-1 text-xs font-medium text-muted">{g().label}</h3>
                </Show>
                <For each={g().items} keyed={(e) => e.id}>
                  {(e) => (
                    <Row
                      entry={e()}
                      unread={!!e().chat && isUnread(e().chat!)}
                      timed={"timed" in g()}
                      menu={() => menu(e())}
                      onOpen={() => open(e())}
                    />
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
      </ContextMenu>
      <Show when={limit() >= SCREENFUL}>
        <More query={pages} />
      </Show>
    </>
  );
}

/**
 * A row: its newest picture (or its kind's mark, so every title starts on one line), title and time,
 * then a chat's last line (or the line a search matched) or, marked as Iterate's, a session's steps;
 * then its menu, which a mouse finds in the time's place on hover. A phone's row has no ⋯, as holding
 * it opens the menu.
 */
function Row(props: {
  entry: Entry;
  unread: boolean;
  timed: boolean;
  menu: () => MenuItem[];
  onOpen: () => void;
}) {
  const e = () => props.entry;
  const href = () => (e().trail ? trailPath(e().id) : `/chat/${e().id}`);
  const cover = () => e().chat?.cover ?? e().trail?.covers[0];
  const isOpen = () =>
    e().trail ? inSession() && e().id === trail() : !inSession() && e().id === current();
  const [open, watch] = menuOpen();
  return (
    <div
      data-chat={e().chat?.id}
      data-trail={e().trail?.ref}
      class={[
        "group relative flex items-center rounded-md [content-visibility:auto] [contain-intrinsic-size:auto_4.125rem] md:[contain-intrinsic-size:auto_3.75rem] hover:bg-default",
        { "bg-default": selecting() ? selected().has(e().id) : isOpen() },
      ]}
    >
      <a
        href={href()}
        onClick={(event) => follow(event, props.onOpen, selecting())}
        draggable="false"
        role={selecting() ? "button" : undefined}
        aria-pressed={selecting() ? (selected().has(e().id) ? "true" : "false") : undefined}
        aria-current={!selecting() && isOpen() ? "page" : undefined}
        class="flex min-h-row min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2.5 text-left"
      >
        <span class="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-default text-muted">
          <Show
            when={cover()}
            fallback={<Icon of={e().trail ? IterationCw : MessageSquare} class="opacity-60" />}
          >
            {(id) => (
              <img
                src={thumbUrl({ id: id() })}
                alt=""
                loading="lazy"
                decoding="async"
                draggable="false"
                class="size-full object-cover"
              />
            )}
          </Show>
        </span>
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="flex w-full items-center gap-2">
            <span
              class={[
                "min-w-0 flex-1 truncate text-base md:text-sm",
                props.unread ? "font-semibold" : "font-medium",
              ]}
            >
              {e().name}
            </span>
            <Show when={props.unread}>
              <span class="size-2 shrink-0 rounded-full bg-brand" />
              <span class="sr-only">Unread</span>
            </Show>
            <span
              class={[
                "shrink-0 text-base text-muted tabular-nums md:text-sm",
                {
                  "pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:opacity-0":
                    desktop() && !selecting(),
                  "pointer-fine:opacity-0": open() && desktop() && !selecting(),
                },
              ]}
            >
              {props.timed ? timeLabel(e().at) : when(e().at)}
            </span>
          </span>
          <span class="truncate text-sm text-muted md:text-xs">
            <Show
              when={e().trail}
              fallback={
                <Show
                  when={e().chat?.status === "running"}
                  fallback={firstLine(e().chat?.match?.line ?? e().chat?.preview)}
                >
                  <span class="animate-pulse text-foreground">
                    {e().chat?.waiting || "Replying…"}
                  </span>
                </Show>
              }
            >
              {(t) => (
                <>
                  <Icon of={IterationCw} class="mr-1 inline size-3.5 align-[-2px]" />
                  Iterate ·{" "}
                  <Show when={t().making} fallback={count(t().steps, "Step")}>
                    <span class="animate-pulse text-foreground">Generating…</span>
                  </Show>
                </>
              )}
            </Show>
          </span>
        </span>
        <Show when={selecting()}>
          <Tick inline on={selected().has(e().id)} />
        </Show>
      </a>
      <Show when={desktop() && !selecting()}>
        <span
          class={[
            "text-muted pointer-fine:absolute pointer-fine:top-1 pointer-fine:right-1 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100",
            { "pointer-fine:opacity-0": !open() },
          ]}
        >
          <Menu
            label="More"
            items={props.menu}
            trigger={(t) => <MoreButton {...watch(t)} size="sm" for={e().name} />}
          />
        </span>
      </Show>
    </div>
  );
}
