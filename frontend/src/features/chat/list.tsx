import { Plus, Search, Trash2 } from "lucide";
import { createSignal, Loading, onCleanup, Show } from "solid-js";

import { useBack } from "../../lib/back";
import { chatItems, useChats } from "../../queries/chat";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { SelectionBar } from "../../ui/selection-bar";
import { TextField } from "../../ui/text-field";
import { setDeleting } from "./current";
import { Rows, useOpenChat } from "./rows";
import { exitSelecting, selected, selecting, setSelected } from "./selection";

/** New Chat, the list's one way to start a chat. */
function NewChat() {
  const openChat = useOpenChat();
  return (
    <Button variant="secondary" onClick={() => openChat("new")}>
      <Icon of={Plus} />
      New Chat
    </Button>
  );
}

let searchField: HTMLInputElement | undefined;
export const focusChatSearch = () => searchField?.focus();

/** Conversations with messages, newest first, searchable over titles and messages. */
export function ChatList() {
  useBack(selecting, exitSelecting);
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
      <div class="flex shrink-0 items-center gap-2">
        <TextField
          class="min-w-0 flex-1"
          label="Search Chats"
          hideLabel
          ref={(el) => (searchField = el)}
          value={typed()}
          onChange={search}
          placeholder="Search Chats"
          icon={<Icon of={Search} />}
          inputmode="search"
        />
        <NewChat />
      </div>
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
