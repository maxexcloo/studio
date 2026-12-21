import { Trash2 } from "lucide";
import { createSignal, Loading, onCleanup, Show } from "solid-js";

import { useBack } from "../../lib/back";
import { chatItems, useChats } from "../../queries/chat";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { SelectionBar } from "../../ui/selection-bar";
import { SidebarList } from "../../ui/sidebar";
import { SearchField } from "../../ui/text-field";
import { setDeleting } from "./current";
import { NewChat } from "./new-chat";
import { Rows } from "./rows";
import { exitSelecting, selected, selecting, setSelected } from "./selection";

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
    <SidebarList
      label="Chats"
      search={
        <SearchField
          class="min-w-0 flex-1"
          label="Search Chats"
          ref={(el) => (searchField = el)}
          value={typed()}
          onChange={search}
        />
      }
      action={<NewChat />}
      footer={
        <Show when={selecting()}>
          {/* Held above the keyboard, or clear of the home indicator, while the list scrolls with the window. */}
          <div class="sticky bottom-(--kb) bg-background pb-[max(0px,calc(env(safe-area-inset-bottom)-var(--kb)))]">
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
      }
    >
      <Loading fallback={<LoadingState label="Loading Chats" />}>
        <Rows q={q()} />
      </Loading>
    </SidebarList>
  );
}
