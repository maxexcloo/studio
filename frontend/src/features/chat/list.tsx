import { useNavigate } from "@solidjs/router";
import {
  Check,
  Ellipsis,
  Images,
  Link,
  MessageSquarePlus,
  Pencil,
  Search,
  SquareCheck,
  Trash2,
} from "lucide";
import { createSignal, For, Loading, onCleanup, onSettled, Show } from "solid-js";

import type { ChatConversation } from "../../api/types.gen";
import { useBack } from "../../lib/back";
import { copy } from "../../lib/clipboard";
import { dayLabel, timeLabel } from "../../lib/format";
import { chatItems, renameChat, useChatModels, useChats } from "../../queries/chat";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { SelectionBar } from "../../ui/selection-bar";
import { TextField } from "../../ui/text-field";
import { askText } from "../gallery/dialogs";
import { current, setDeleting } from "./current";
import { setHandover } from "./links";
import {
  exitSelecting,
  selected,
  selecting,
  setSelected,
  setSelecting,
  toggleSelected,
} from "./selection";
import { useIsUnread } from "./unread";

/**
 * A conversation's menu, shared by its list row (which adds Select) and the thread header. Rename
 * and Delete wait while it replies.
 */
export function chatMenu(
  c: ChatConversation,
  navigate: (to: string) => void,
  row = false,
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
    {
      label: "Copy Chat Link",
      divider: row,
      icon: <Icon of={Link} />,
      onSelect: () => void copy(`${location.origin}/chat/${c.id}`),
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
          run: (title) => void renameChat({ ...c, title }),
        }),
    },
    {
      label: "Results",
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
    navigate(`/chat/${id}`);
  };
}

/** Select and New Chat, in the list's header. */
function ChatTools() {
  useBack(selecting, exitSelecting);
  const openChat = useOpenChat();
  return (
    <>
      <Button
        variant={selecting() ? "secondary" : "ghost"}
        label="Select"
        onClick={() => (selecting() ? exitSelecting() : setSelecting(true))}
      >
        <Icon of={SquareCheck} />
      </Button>
      <Button variant="ghost" label="New Chat" onClick={() => openChat("new")}>
        <Icon of={MessageSquarePlus} />
      </Button>
    </>
  );
}

/** Conversations newest first, searchable over titles and messages. */
/** The chat list. */
export function ChatList() {
  const [typed, setTyped] = createSignal("");
  const [q, setQ] = createSignal("");
  let timer = 0;
  const search = (v: string) => {
    setTyped(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => setQ(v.trim()), 250);
  };
  const chats = useChats(() => q());
  const all = () => chatItems(chats.data);
  onCleanup(exitSelecting);
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2">
      <div class="flex h-9 shrink-0 items-center gap-1 pl-1">
        <h2 class="flex-1 text-base font-medium">Chats</h2>
        <ChatTools />
      </div>
      <TextField
        label="Search Chats"
        hideLabel
        value={typed()}
        onChange={search}
        placeholder="Search Chats"
        icon={<Icon of={Search} />}
        class="[&_input]:text-base md:[&_input]:text-sm"
      />
      <nav aria-label="Chats" class="pane -mx-2 flex min-h-0 flex-1 flex-col px-2">
        <Loading fallback={<LoadingState label="Loading Chats" />}>
          <Rows q={q()} />
        </Loading>
      </nav>
      <Show when={selecting()}>
        {/* Held above the keyboard at the bottom while the list scrolls with the window. */}
        <div class="sticky bottom-(--kb) bg-background">
          <SelectionBar
            inline
            count={selected().size}
            onExit={exitSelecting}
            select={[
              {
                label: "All",
                onSelect: () => setSelected(new Set(all().map((c) => c.id))),
              },
              { label: "None", onSelect: () => setSelected(new Set<string>()) },
            ]}
          >
            <Show when={selected().size}>
              <Button
                variant="ghost"
                size="sm"
                class="shrink-0 text-danger"
                disabled={all().some((c) => selected().has(c.id) && c.status === "running")}
                onClick={() => setDeleting(all().filter((c) => selected().has(c.id)))}
              >
                <Icon of={Trash2} />
                Delete
              </Button>
            </Show>
          </SelectionBar>
        </div>
      </Show>
    </div>
  );
}

function Rows(props: { q: string }) {
  const navigate = useNavigate();
  const openChat = useOpenChat();
  const chats = useChats(() => props.q);
  const chatModels = useChatModels();
  const models = useModels();
  const isUnread = useIsUnread();
  const model = (id: string) =>
    chatModels.data.find((m) => m.id === id)?.name ?? modelName(models.data, id);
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
  return (
    <>
      <For each={rows()} fallback={<Empty>{props.q ? "No chats match." : "No chats."}</Empty>}>
        {(c) => (
          <div class="relative">
            <button
              type="button"
              onClick={() => (selecting() ? toggleSelected(c.id) : openChat(c.id))}
              aria-pressed={selecting() ? (selected().has(c.id) ? "true" : "false") : undefined}
              aria-current={!selecting() && c.id === current() ? "page" : undefined}
              class={[
                "flex min-h-row w-full items-center gap-3 rounded-md py-2 pr-2 pl-1 text-left hover:bg-default aria-[current]:bg-default aria-pressed:bg-default",
              ]}
            >
              <Show when={selecting()}>
                <span
                  class={[
                    "grid size-5 shrink-0 place-items-center rounded-full border-2",
                    selected().has(c.id)
                      ? "tick border-accent bg-accent text-accent-foreground"
                      : "border-muted",
                  ]}
                >
                  <Show when={selected().has(c.id)}>
                    <Icon of={Check} class="size-3" />
                  </Show>
                </span>
              </Show>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="flex w-full items-baseline gap-2">
                  <span
                    class={[
                      "min-w-0 flex-1 truncate text-base md:text-sm",
                      { "font-semibold": isUnread(c) },
                    ]}
                  >
                    {c.title}
                  </span>
                  <Show when={isUnread(c)}>
                    <span class="size-2 shrink-0 self-center rounded-full bg-brand" />
                    <span class="sr-only">Unread</span>
                  </Show>
                  <span class="shrink-0 text-xs text-muted tabular-nums">{when(c.updatedAt)}</span>
                </span>
                <span class={["truncate text-xs text-muted", { "pr-8": !selecting() }]}>
                  <Show when={c.status === "running"} fallback={model(c.model)}>
                    <span class="animate-pulse text-foreground">Replying…</span>
                  </Show>
                </span>
              </span>
            </button>
            <Show when={!selecting()}>
              <div class="absolute right-0.5 bottom-0.5">
                <Menu
                  trigger={(t) => (
                    <Button {...t} variant="ghost" size="sm" label={`${c.title} Menu`}>
                      <Icon of={Ellipsis} />
                    </Button>
                  )}
                  items={chatMenu(c, navigate, true)}
                />
              </div>
            </Show>
          </div>
        )}
      </For>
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
