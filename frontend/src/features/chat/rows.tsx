import { useNavigate } from "@solidjs/router";
import {
  Ellipsis,
  FileDown,
  Images,
  Link,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  ScrollText,
  Shuffle,
  SquareCheck,
  Trash2,
} from "lucide";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { ChatConversation } from "../../api/types.gen";
import type { ChatView } from "../../data/plugins/chat/queries";
import { copy } from "../../lib/clipboard";
import { dayLabel, timeLabel } from "../../lib/format";
import { follow } from "../../lib/link";
import { chatItems, updateChat, useChats } from "../../queries/chat";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { askText } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem, newTab } from "../../ui/menu";
import { Tick } from "../../ui/selection-bar";
import { current, setDeleting, setJump } from "./current";
import { exportChat } from "./export";
import { setHandover } from "./links";
import { selected, selecting, setSelected, setSelecting, toggleSelected } from "./selection";
import { useIsUnread } from "./unread";

/** How far the pictures in one request differ from one another. */
const VARIETY = [
  { value: "low", label: "Low", description: "Close variations of one idea" },
  { value: "", label: "Medium", description: "A distinct prompt for each" },
  { value: "high", label: "High", description: "Different subjects, settings & looks" },
];

/** Edits what every reply in a chat follows, which the assistant also saves as the person sets it. */
export const editInstructions = (c: ChatConversation) =>
  askText({
    title: "Standing Instructions",
    label: "Instructions",
    action: "Save",
    initial: c.instructions,
    long: true,
    optional: true,
    hint: "Every reply in this chat follows them. Studio adds what you ask to keep for the whole chat.",
    run: (instructions) => void updateChat(c.id, { instructions }),
  });

/**
 * A conversation's menu, shared by its list row (which adds Select at the top and Pin) and the
 * thread header (which counts the chat's results): Select, organising, links/export/gallery, then
 * Delete. Rename and Delete wait while it replies.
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
            label: "Select",
            icon: <Icon of={SquareCheck} />,
            onSelect: () => {
              setSelected(new Set([c.id]));
              setSelecting(true);
            },
          },
        ]
      : []),
    ...(row ? newTab(`/chat/${c.id}`) : []),
    {
      label: "Standing Instructions…",
      divider: row,
      icon: <Icon of={ScrollText} />,
      onSelect: () => editInstructions(c),
    },
    {
      label: "Variety",
      icon: <Icon of={Shuffle} />,
      hint: VARIETY.find((v) => v.value === (c.variety ?? ""))?.label,
      items: VARIETY.map((v) => ({
        label: v.label,
        description: v.description,
        checked: (c.variety ?? "") === v.value,
        onSelect: () => void updateChat(c.id, { variety: v.value }),
      })),
    },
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
      label: "Show in Gallery",
      hint: results ? String(results) : undefined,
      icon: <Icon of={Images} />,
      onSelect: () => navigate(`/images?origin=chat&origin-ref=${c.id}`),
    },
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
 * The rows, under Pinned, then Today and Earlier when latest change first; a row's menu opens from
 * its ⋯, a right-click or a hold. `onReset` clears the filters in use.
 */
export function Rows(props: { view: ChatView; onReset?: () => void }) {
  const navigate = useNavigate();
  const openChat = useOpenChat();
  const chats = useChats(() => props.view);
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
  const groups = createMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const pinned: ChatConversation[] = [],
      today: ChatConversation[] = [],
      earlier: ChatConversation[] = [];
    for (const c of rows()) {
      if (c.pinned) pinned.push(c);
      else if (props.view.sort) earlier.push(c);
      else if (c.updatedAt >= todayStart) today.push(c);
      else earlier.push(c);
    }
    return [
      { label: "Pinned", items: pinned },
      { label: "Today", items: today },
      { label: props.view.sort ? "" : "Earlier", items: earlier },
    ].filter((g) => g.items.length);
  });
  const [menuFor, setMenuFor] = createSignal<ChatConversation>();
  return (
    <>
      <ContextMenu
        class="flex flex-1 flex-col"
        items={() => (menuFor() && !selecting() ? chatMenu(menuFor()!, navigate, true) : [])}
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
              props.view.q || props.onReset ? (
                <Empty
                  title="No Matching Chats"
                  action={
                    props.onReset && (
                      <Button variant="secondary" onClick={() => props.onReset?.()}>
                        Use Default
                      </Button>
                    )
                  }
                />
              ) : (
                <Empty>No chats.</Empty>
              )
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
                      navigate={navigate}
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
function Row(props: {
  chat: ChatConversation;
  unread: boolean;
  navigate: (to: string) => void;
  onOpen: () => void;
}) {
  const c = () => props.chat;
  return (
    <div
      data-chat={c().id}
      class={[
        "group relative flex items-center rounded-md [content-visibility:auto] [contain-intrinsic-size:auto_60px] hover:bg-default",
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
        <Show when={selecting()}>
          <Tick inline on={selected().has(c().id)} />
        </Show>
      </a>
      <Show when={!selecting()}>
        <span class="text-muted pointer-fine:absolute pointer-fine:top-1 pointer-fine:right-1 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100 pointer-fine:has-aria-expanded:opacity-100">
          <Menu
            label="Chat Menu"
            items={() => chatMenu(c(), props.navigate, true)}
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
