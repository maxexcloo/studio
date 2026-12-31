import { Trash2 } from "lucide";
import { Loading, onCleanup, Show } from "solid-js";

import { assistantKeys } from "../../../data/prompts/assistant";
import { useDismiss } from "../../../lib/history/back";
import { createSearch } from "../../../lib/lists/search";
import { persisted } from "../../../lib/saved/persisted";
import { queryClient, ready } from "../../../queries/client/client";
import { useChatFamily, useChatModels } from "../../../queries/models/assistant";
import { SelectionBar } from "../../../ui/bars/selection-bar";
import { Button } from "../../../ui/buttons/button";
import { SearchField } from "../../../ui/fields/text-field";
import { FilterFacets, ModelChoices } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { SortMenu } from "../../../ui/menus/sort-menu";
import { SidebarList } from "../../../ui/pages/sidebar";
import { setDeleting } from "../conversation/asked";
import { chatKeys, type ChatView } from "../conversation/cache";
import { chatItems, useChats } from "../conversation/queries";
import { exitSelecting, selected, selecting, setSelected } from "../menu/chat-menu";
import { NewChat } from "./new-chat";
import { Rows } from "./rows";

let searchField: HTMLInputElement | undefined;
export const focusChatSearch = () => searchField?.focus();

const SORTS = [
  [
    { value: "", label: "Recently Active" },
    { value: "activeReverse", label: "Least Recently Active" },
  ],
  [
    { value: "newest", label: "Newest First" },
    { value: "oldest", label: "Oldest First" },
  ],
  [
    { value: "name", label: "Name A–Z" },
    { value: "nameReverse", label: "Name Z–A" },
  ],
];
const NO_FILTERS = { media: false, pinned: false, model: "" };
const [shown, setShown] = persisted("chat-list", { sort: "", ...NO_FILTERS });

/** Conversations with messages, latest change first, searchable over titles and messages. */
export function ChatList() {
  useDismiss(selecting, exitSelecting);
  const [typed, q, search] = createSearch();
  const view = (): ChatView => ({
    q: q() || undefined,
    sort: shown.sort || undefined,
    media: shown.media ? "true" : undefined,
    pinned: shown.pinned ? "true" : undefined,
    model: shown.model || undefined,
  });
  const chats = useChats(view);
  const all = () => chatItems(chats.data);
  const facets = () => chats.data?.pages[0]?.facets;
  const models = useChatModels(),
    family = useChatFamily();
  const chatModels = () => {
    const used = new Set(facets()?.models ?? []);
    return (ready(models) ?? []).filter(
      (m) => !m.member && (used.has(m.id) || (shown.model && m.id === shown.model)),
    );
  };
  const showMedia = () => !!facets()?.hasMedia || shown.media;
  const showModels = () => chatModels().length > 1 || !!shown.model;
  const showPinned = () => !!facets()?.hasPinned || shown.pinned;
  const filters = () => +shown.media + +shown.pinned + +!!shown.model;
  const hasFilters = () => showMedia() || showModels() || showPinned();
  onCleanup(exitSelecting);
  return (
    <SidebarList
      label="Chats"
      place="chat:list"
      onRefresh={() => {
        // Read for as long as Radiance isn't answering, which the pull doesn't wait for.
        void queryClient.invalidateQueries({ queryKey: assistantKeys.models });
        return queryClient.invalidateQueries({ queryKey: chatKeys.all });
      }}
      search={
        <SearchField
          class="min-w-0 flex-1"
          label="Search Chats"
          ref={(el) => (searchField = el)}
          value={typed()}
          onChange={search}
        />
      }
      sort={
        <SortMenu
          groups={SORTS}
          value={shown.sort}
          fallback=""
          onChange={(sort) => setShown({ sort })}
        />
      }
      filters={
        <FilterPopup
          active={filters()}
          disabled={!hasFilters() && !filters()}
          onReset={() => setShown(NO_FILTERS)}
        >
          <Show when={showMedia()}>
            <FilterFacets
              facets={[
                {
                  title: "Media",
                  value: shown.media ? "yes" : "",
                  options: [{ value: "yes", label: "Has Media" }],
                  onChange: (v) => setShown({ media: !!v }),
                },
              ]}
            />
          </Show>
          <Show when={showModels()}>
            <ModelChoices
              value={shown.model}
              models={chatModels().map((m) => ({ ...m, family: family(m) }))}
              onChange={(model) => setShown({ model })}
            />
          </Show>
          <Show when={showPinned()}>
            <FilterFacets
              facets={[
                {
                  title: "Pinned",
                  value: shown.pinned ? "yes" : "",
                  options: [{ value: "yes", label: "Pinned" }],
                  onChange: (v) => setShown({ pinned: !!v }),
                },
              ]}
            />
          </Show>
        </FilterPopup>
      }
      primary={<NewChat />}
      footer={
        <Show when={selecting()}>
          {/* Held above the keyboard, or clear of the home indicator, while the list scrolls with the window. */}
          <div class="pointer-events-none sticky bottom-(--kb) z-(--layer-raised) pb-[max(--spacing(3),calc(env(safe-area-inset-bottom)-var(--kb)))]">
            <SelectionBar
              inline
              count={selected().size}
              onExit={exitSelecting}
              total={all().length}
              onAll={() => setSelected(new Set(all().map((c) => c.id)))}
            >
              <Show when={selected().size}>
                <Button
                  variant="ghost"
                  size="sm"
                  label="Delete"
                  class="shrink-0"
                  tone="danger"
                  disabled={all().some((c) => selected().has(c.id) && c.status === "running")}
                  onClick={() => setDeleting(all().filter((c) => selected().has(c.id)))}
                >
                  <Icon of={Trash2} />
                </Button>
              </Show>
            </SelectionBar>
          </div>
        </Show>
      }
    >
      <Loading fallback={<LoadingState label="Loading Chats" />}>
        <Rows view={view()} filtered={!!filters()} />
      </Loading>
    </SidebarList>
  );
}
