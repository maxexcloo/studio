import { useNavigate } from "@solidjs/router";
import {
  FileDown,
  Images,
  Layers,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Pin,
  PinOff,
  SquareCheck,
  Trash2,
} from "lucide";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { ChatConversation } from "../../api/types.gen";
import { setHandover } from "../../app/openers/handover";
import { follow } from "../../lib/history/link";
import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { ticked } from "../../lib/lists/ticked";
import { desktop } from "../../lib/screen/viewport";
import { dayLabel, timeLabel } from "../../lib/values/format";
import { Tick } from "../../ui/bars/selection-bar";
import { Button } from "../../ui/buttons/button";
import { askText } from "../../ui/dialogs/dialogs";
import { Empty } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { ContextMenu } from "../../ui/menus/context-menu";
import { Menu, type MenuItem, MoreButton, newTab } from "../../ui/menus/menu";
import { group, menuSection } from "../../ui/menus/menu-items";
import { More } from "../../ui/pages/load-more";
import { showResults } from "../items/send/show-results";
import type { ChatView } from "./cache";
import { current, setDeleting, setJump } from "./current";
import { exportChat } from "./export";
import { menuOpen } from "./menu-open";
import { useProjectMenu } from "./project-menu";
import { chatItems, updateChat, useChats } from "./queries";
import { copyLinks, shareRows, useChatLinks } from "./share";
import { useIsUnread } from "./unread";

/** The conversations ticked in the list. */
export const {
  selecting,
  setSelecting,
  selected,
  setSelected,
  exitSelecting,
  finished,
  toggleSelected,
} = ticked();

/**
 * A conversation's menu, in the same sections on its list row and in the thread header (which counts
 * the chat's results): opening it, on a row alone; organising it; copying, exporting, sharing and its
 * results; then Revoke Link and Delete. Rename and Delete wait while it replies.
 */
export function chatMenu(
  c: ChatConversation,
  navigate: (to: string) => void,
  projectMenu: (chat: string) => MenuItem[],
  row = false,
  results?: number,
): MenuItem[] {
  const { share, revoke } = shareRows(c);
  const open: MenuItem[] = row
    ? [
        {
          label: "Select",
          icon: <Icon of={SquareCheck} />,
          onSelect: () => {
            setSelected(new Set([c.id]));
            setSelecting(true);
          },
        },
        ...newTab(`/chat/${c.id}`),
      ]
    : [];
  const organise: MenuItem[] = [
    ...projectMenu(c.id),
    {
      label: c.pinned ? "Unpin" : "Pin",
      slot: "Pin",
      icon: <Icon of={c.pinned ? PinOff : Pin} />,
      onSelect: () => void updateChat(c.id, { pinned: !c.pinned }),
    },
    {
      label: "Rename…",
      icon: <Icon of={Pencil} />,
      disabled: c.status === "running",
      onSelect: () =>
        askText({
          title: "Rename Chat",
          label: "Title",
          action: "Rename",
          initial: c.title,
          run: (title) => void updateChat(c.id, { title }),
        }),
    },
  ];
  return [
    ...open,
    ...(open.length ? group(organise) : organise),
    ...group(
      menuSection([
        copyLinks(c),
        {
          label: "Export as Markdown",
          icon: <Icon of={FileDown} />,
          onSelect: () => void exportChat(c),
        },
        ...share,
        {
          label: "Review Chat",
          icon: <Icon of={Layers} />,
          onSelect: () =>
            void showResults(navigate, { origin: "chat", ref: c.id, title: c.title }, true),
        },
        {
          label: "Show in Gallery",
          hint: results ? String(results) : undefined,
          icon: <Icon of={Images} />,
          onSelect: () => void showResults(navigate, { origin: "chat", ref: c.id, title: c.title }),
        },
      ]),
    ),
    ...group([
      ...revoke,
      {
        label: "Delete",
        icon: <Icon of={Trash2} />,
        danger: true,
        disabled: c.status === "running",
        onSelect: () => setDeleting([c]),
      },
    ]),
  ];
}

/** Today's time, else the day. */
const when = (t: number) => (dayLabel(t) === "Today" ? timeLabel(t) : dayLabel(t));

/** Opens a chat at its address, dropping any draft handed over for a new one. */
export function useOpenChat() {
  const navigate = useNavigate();
  return (id: string) => {
    setHandover(undefined);
    navigate(`/chat/${id}`, {
      scroll: false,
      state: location.pathname === "/chat" ? { fromChats: true } : undefined,
    });
  };
}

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
 * first; a row's menu opens from a right-click, a hold or, but on phones, its ⋯. `filtered` says
 * filters are in use.
 */
export function Rows(props: { view: ChatView; filtered?: boolean }) {
  const navigate = useNavigate();
  const openChat = useOpenChat();
  const chats = useChats(() => props.view);
  const isUnread = useIsUnread();
  // Read ahead, so a menu opens with the chat's public link known.
  useChatLinks();
  // A screenful of rows renders with the list and the rest just after its first frame, so Chat opens at once.
  const [all, setAll] = createSignal(false);
  onSettled(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => (timer = window.setTimeout(() => setAll(true))));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  });
  const rows = () => (all() ? chatItems(chats.data) : chatItems(chats.data).slice(0, 15));
  const groups = createMemo(() => {
    const now = new Date();
    const start = (daysAgo: number) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
    const pinned: ChatConversation[] = [],
      today: ChatConversation[] = [],
      yesterday: ChatConversation[] = [],
      week: ChatConversation[] = [],
      earlier: ChatConversation[] = [];
    for (const c of rows()) {
      if (c.pinned) pinned.push(c);
      else if (props.view.sort) earlier.push(c);
      else if (c.updatedAt >= start(0)) today.push(c);
      else if (c.updatedAt >= start(1)) yesterday.push(c);
      else if (c.updatedAt >= start(7)) week.push(c);
      else earlier.push(c);
    }
    return [
      { label: "Pinned", items: pinned },
      { label: "Today", items: today },
      // Under its own heading a row needn't say Yesterday again.
      { label: "Yesterday", items: yesterday, timed: true },
      { label: "Previous 7 Days", items: week },
      { label: props.view.sort ? "" : "Earlier", items: earlier },
    ].filter((g) => g.items.length);
  });
  const [menuFor, setMenuFor] = createSignal<ChatConversation>();
  const projectMenu = useProjectMenu();
  return (
    <>
      <ContextMenu
        class="flex flex-1 flex-col"
        items={() =>
          menuFor() && !selecting() ? chatMenu(menuFor()!, navigate, projectMenu, true) : []
        }
      >
        <div
          class="flex flex-1 flex-col no-callout"
          onContextMenu={(e) => {
            const id = (e.target as HTMLElement).closest<HTMLElement>("[data-chat]")?.dataset.chat;
            const c = rows().find((x) => x.id === id);
            if (!c || selecting()) return e.preventDefault();
            setMenuFor(c);
          }}
        >
          <For
            each={groups()}
            keyed={(g) => g.label}
            fallback={
              props.view.q || props.filtered ? <Empty>No Matches</Empty> : <Empty>No Chats</Empty>
            }
          >
            {(g) => (
              <section aria-label={g().label || undefined}>
                <Show when={g().label}>
                  <h3 class="px-2 pt-4 pb-1 text-xs font-medium text-muted">{g().label}</h3>
                </Show>
                <For each={g().items} keyed={(c) => c.id}>
                  {(c) => (
                    <Row
                      chat={c()}
                      unread={isUnread(c())}
                      timed={"timed" in g()}
                      navigate={navigate}
                      project={projectMenu}
                      onOpen={() => {
                        if (selecting()) return toggleSelected(c().id);
                        const match = c().match;
                        setJump(match && { chat: c().id, message: match.messageId });
                        openChat(c().id);
                      }}
                    />
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
      </ContextMenu>
      <Show when={all()}>
        <More query={chats} />
      </Show>
    </>
  );
}

/**
 * A chat's row: its newest picture (or a chat mark, so every title starts on one line), title, last
 * line (or the line a search matched) and time, then its menu, which a mouse finds in the time's
 * place on hover. A phone's row has no ⋯, as holding it opens the menu.
 */
function Row(props: {
  chat: ChatConversation;
  unread: boolean;
  timed: boolean;
  navigate: (to: string) => void;
  project: (chat: string) => MenuItem[];
  onOpen: () => void;
}) {
  const c = () => props.chat;
  const [open, watch] = menuOpen();
  return (
    <div
      data-chat={c().id}
      class={[
        "group relative flex items-center rounded-md [content-visibility:auto] [contain-intrinsic-size:auto_4.125rem] md:[contain-intrinsic-size:auto_3.75rem] hover:bg-default",
        { "bg-default": selecting() ? selected().has(c().id) : c().id === current() },
      ]}
    >
      <a
        href={`/chat/${c().id}`}
        onClick={(e) => follow(e, props.onOpen, selecting())}
        draggable="false"
        role={selecting() ? "button" : undefined}
        aria-pressed={selecting() ? (selected().has(c().id) ? "true" : "false") : undefined}
        aria-current={!selecting() && c().id === current() ? "page" : undefined}
        class="flex min-h-row min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2.5 text-left"
      >
        <span class="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-default text-muted">
          <Show when={c().cover} fallback={<Icon of={MessageSquare} class="opacity-60" />}>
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
              {c().title}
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
              {props.timed ? timeLabel(c().updatedAt) : when(c().updatedAt)}
            </span>
          </span>
          <span class="truncate text-sm text-muted md:text-xs">
            <Show
              when={c().status === "running"}
              fallback={firstLine(c().match?.line ?? c().preview)}
            >
              <span class="animate-pulse text-foreground">{c().waiting || "Replying…"}</span>
            </Show>
          </span>
        </span>
        <Show when={selecting()}>
          <Tick inline on={selected().has(c().id)} />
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
            items={() => chatMenu(c(), props.navigate, props.project, true)}
            trigger={(t) => <MoreButton {...watch(t)} size="sm" for={c().title} />}
          />
        </span>
      </Show>
    </div>
  );
}

/** New Chat, beside the list's search and on the right of an open chat's header. */
export function NewChat(props: { class?: string }) {
  const openChat = useOpenChat();
  return (
    <Button
      variant="ghost"
      label="New Chat"
      keys={SHORTCUTS.Chat.newChat.keys}
      class={props.class}
      onClick={() => openChat("new")}
    >
      <Icon of={MessageSquarePlus} />
    </Button>
  );
}
