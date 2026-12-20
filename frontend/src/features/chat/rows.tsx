import { useNavigate } from "@solidjs/router";
import {
  Check,
  Ellipsis,
  FileDown,
  Images,
  Link,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  ScrollText,
  SquareCheck,
  Trash2,
} from "lucide";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { ChatConversation } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { dayLabel, timeLabel } from "../../lib/format";
import { chatItems, updateChat, useChats } from "../../queries/chat";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { askText } from "../gallery/dialogs";
import { current, setDeleting, setJump } from "./current";
import { exportChat } from "./export";
import { setHandover } from "./links";
import { selected, selecting, setSelected, setSelecting, toggleSelected } from "./selection";
import { useIsUnread } from "./unread";

/**
 * A conversation's menu, shared by its list row (which adds Pin and Select) and the thread header
 * (which counts the chat's results). Rename and Delete wait while it replies.
 */
export function chatMenu(
  c: ChatConversation,
  navigate: (to: string) => void,
  row = false,
  results?: number,
): MenuItem[] {
  return [
    ...(row
      ? [
          {
            label: c.pinned ? "Unpin" : "Pin",
            icon: <Icon of={c.pinned ? PinOff : Pin} />,
            onSelect: () => void updateChat(c.id, { pinned: !c.pinned }),
          },
        ]
      : []),
    {
      label: "Show in Gallery",
      divider: true,
      hint: results ? String(results) : undefined,
      icon: <Icon of={Images} />,
      onSelect: () => navigate(`/images?origin=chat&origin-ref=${c.id}`),
    },
    {
      label: "Copy Chat Link",
      divider: true,
      icon: <Icon of={Link} />,
      onSelect: () => void copy(`${location.origin}/chat/${c.id}`),
    },
    {
      label: "Export as Markdown",
      icon: <Icon of={FileDown} />,
      onSelect: () => void exportChat(c),
    },
    {
      label: "Instructions…",
      divider: true,
      icon: <Icon of={ScrollText} />,
      onSelect: () =>
        askText({
          title: "Chat Instructions",
          label: "Instructions",
          action: "Save",
          initial: c.instructions,
          long: true,
          optional: true,
          hint: "Every reply in this chat follows them.",
          run: (instructions) => void updateChat(c.id, { instructions }),
        }),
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
    ...(row
      ? [
          {
            label: "Select",
            icon: <Icon of={SquareCheck} />,
            onSelect: () => {
              setSelected(new Set([c.id]));
              setSelecting(true);
            },
          },
        ]
      : []),
    {
      label: "Delete",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      disabled: c.status === "running",
      onSelect: () => setDeleting([c]),
    },
  ];
}

/** Today's time, else the day. */
const when = (t: number) => (dayLabel(t) === "Today" ? timeLabel(t) : dayLabel(t));

/** Opens a chat at its address, dropping any draft handed over for a new one. */
export function useOpenChat() {
  const navigate = useNavigate();
  return (id: string) => {
    setHandover(undefined);
    navigate(`/chat/${id}`);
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

/** The rows, under Pinned, Today and Earlier; a row's menu opens from its ⋯, a right-click or a hold. */
export function Rows(props: { q: string }) {
  const navigate = useNavigate();
  const openChat = useOpenChat();
  const chats = useChats(() => props.q);
  const isUnread = useIsUnread();
  // A screenful of rows renders with the list and the rest just after its first frame, so Chat opens at once.
  const [all, setAll] = createSignal(false, { ownedWrite: true });
  onSettled(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => (timer = window.setTimeout(() => setAll(true))));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  });
  const rows = () => (all() ? chatItems(chats.data) : chatItems(chats.data).slice(0, 15));
  const group = (c: ChatConversation) =>
    c.pinned ? "Pinned" : dayLabel(c.updatedAt) === "Today" ? "Today" : "Earlier";
  const groups = createMemo(() =>
    ["Pinned", "Today", "Earlier"]
      .map((label) => ({ label, items: rows().filter((c) => group(c) === label) }))
      .filter((g) => g.items.length),
  );
  const [menuFor, setMenuFor] = createSignal<ChatConversation>();
  return (
    <>
      <ContextMenu
        items={() => (menuFor() && !selecting() ? chatMenu(menuFor()!, navigate, true) : [])}
      >
        <div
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
            fallback={<Empty>{props.q ? "No chats match." : "No chats."}</Empty>}
          >
            {(g) => (
              <section aria-label={g().label}>
                <h3 class="px-2 pt-4 pb-1 text-xs font-medium text-muted">{g().label}</h3>
                <For each={g().items} keyed={(c) => c.id}>
                  {(c) => (
                    <Row
                      chat={c()}
                      unread={isUnread(c())}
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
      <Show when={chats.hasNextPage}>
        <Button
          variant="ghost"
          class="w-full"
          disabled={chats.isFetchingNextPage}
          onClick={() => void chats.fetchNextPage()}
        >
          Load More
        </Button>
      </Show>
    </>
  );
}

/**
 * A chat's row: its newest picture (or a chat mark, so every title starts on one line), title, last
 * line (or the line a search matched) and time, then its menu, which a mouse finds in the time's
 * place on hover.
 */
function Row(props: { chat: ChatConversation; unread: boolean; onOpen: () => void }) {
  const navigate = useNavigate();
  const c = () => props.chat;
  return (
    <div
      data-chat={c().id}
      class={[
        "group relative flex items-center rounded-md hover:bg-default",
        { "bg-default": selecting() ? selected().has(c().id) : c().id === current() },
      ]}
    >
      <button
        type="button"
        onClick={() => props.onOpen()}
        aria-pressed={selecting() ? (selected().has(c().id) ? "true" : "false") : undefined}
        aria-current={!selecting() && c().id === current() ? "page" : undefined}
        class="flex min-h-row min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2.5 text-left"
      >
        <Show when={selecting()}>
          <span
            class={[
              "grid size-5 shrink-0 place-items-center rounded-full border-2",
              selected().has(c().id)
                ? "tick border-accent bg-accent text-accent-foreground"
                : "border-muted",
            ]}
          >
            <Show when={selected().has(c().id)}>
              <Icon of={Check} class="size-3" />
            </Show>
          </span>
        </Show>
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
                "shrink-0 text-xs text-muted tabular-nums",
                {
                  "pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:opacity-0 pointer-fine:group-has-aria-expanded:opacity-0":
                    !selecting(),
                },
              ]}
            >
              {when(c().updatedAt)}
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
      </button>
      <Show when={!selecting()}>
        <span class="text-muted pointer-fine:absolute pointer-fine:top-1 pointer-fine:right-1 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100 pointer-fine:has-aria-expanded:opacity-100">
          <Menu
            label="Chat Menu"
            items={chatMenu(c(), navigate, true)}
            trigger={(t) => (
              <Button {...t} variant="ghost" size="sm" label={`More for ${c().title}`}>
                <Icon of={Ellipsis} />
              </Button>
            )}
          />
        </span>
      </Show>
    </div>
  );
}
