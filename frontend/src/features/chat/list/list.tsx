import { Trash2 } from "lucide";
import { createMemo, Loading, onCleanup, Show } from "solid-js";

import type { ChatConversation } from "../../../api/types.gen";
import { keys } from "../../../data/cache/queries";
import { assistantKeys } from "../../../data/prompts/assistant";
import { useDismiss } from "../../../lib/history/back";
import { createSearch } from "../../../lib/lists/search";
import { count } from "../../../lib/values/format";
import { queryClient, ready } from "../../../queries/client/client";
import { useChatFamily, useChatModels } from "../../../queries/models/assistant";
import { useModelNameOrId, useModels } from "../../../queries/models/models";
import { SelectionBar } from "../../../ui/bars/selection-bar";
import { ShowMenu } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { SearchField } from "../../../ui/fields/text-field";
import { FilterFacets, ModelChoices } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { SortMenu } from "../../../ui/menus/sort-menu";
import { SidebarList } from "../../../ui/pages/sidebar";
import { useDiscard } from "../../iterate/discard";
import { findTrails } from "../../iterate/find";
import type { Trail } from "../../iterate/steps";
import { trailWriting } from "../../iterate/trail-menu";
import { setDeleting } from "../conversation/asked";
import { chatKeys, type ChatView } from "../conversation/cache";
import { chatItems, useChats } from "../conversation/queries";
import { exitSelecting, finished, selected, selecting, setSelected } from "../menu/chat-menu";
import { useRemoveChats } from "../menu/remove";
import { everyId, ofChat, ofTrail, ticked, together } from "./entries";
import { New } from "./new-chat";
import { Rows } from "./rows";
import { type Kind, NO_FILTERS, setShown, showKind, shown } from "./shown";

let searchField: HTMLInputElement | undefined;
export const focusChatSearch = () => searchField?.focus();

const ACTIVE = [
  { value: "", label: "Recently Active" },
  { value: "activeReverse", label: "Least Recently Active" },
];
const STEPS = [
  { value: "steps", label: "Most Steps" },
  { value: "stepsReverse", label: "Fewest Steps" },
];
const MADE = [
  { value: "newest", label: "Newest First" },
  { value: "oldest", label: "Oldest First" },
];
const NAMED = [
  { value: "name", label: "Name A–Z" },
  { value: "nameReverse", label: "Name Z–A" },
];
/** The sorts each kind has; together, those that say the same of both. */
const SORTS: Record<Kind, { value: string; label: string }[][]> = {
  "": [ACTIVE, NAMED],
  chats: [ACTIVE, MADE, NAMED],
  iterate: [ACTIVE, STEPS, NAMED, MADE],
};
const KINDS: { value: Kind; label: string }[] = [
  { value: "", label: "All" },
  { value: "chats", label: "Chats" },
  { value: "iterate", label: "Iterate" },
];

/**
 * Chats with messages and Iterate sessions in one list, latest change first, searchable over titles,
 * messages and prompts. `chats` is off for an account without Chat, which lists sessions alone.
 */
export function ChatList(props: { trails: Trail[]; loading: boolean; chats: boolean }) {
  useDismiss(selecting, exitSelecting);
  const [typed, q, search] = createSearch();
  // Where only one kind can be listed there is nothing to choose.
  const choice = () => props.chats && (props.trails.length > 0 || shown.show !== "");
  const kind = (): Kind => (props.chats ? shown.show : "iterate");
  const listsChats = () => kind() !== "iterate";
  const sort = () => {
    const known = SORTS[kind()].flat().some((s) => s.value === shown.sort);
    return known ? shown.sort : "";
  };
  const view = (): ChatView => ({
    q: q() || undefined,
    sort: sort() || undefined,
    media: shown.media ? "true" : undefined,
    pinned: shown.pinned ? "true" : undefined,
    model: shown.model || undefined,
  });
  const chats = useChats(view, listsChats);
  const read = () => (listsChats() ? chatItems(chats.data) : []);
  const trails = createMemo(() =>
    kind() === "chats" ? [] : findTrails(props.trails, { ...shown, q: q(), sort: sort() }),
  );
  // What the rows, Select All and its count go by: a session waiting for chats still to come is in none.
  const entries = createMemo(() =>
    together(
      read().map(ofChat),
      trails().map(ofTrail),
      sort(),
      listsChats() && !!chats.hasNextPage,
    ),
  );
  const facets = () => (listsChats() ? chats.data?.pages[0]?.facets : undefined);
  const models = useChatModels(),
    family = useChatFamily(),
    media = useModels(),
    modelName = useModelNameOrId();
  const choices = () => {
    const used = new Set(facets()?.models ?? []);
    const drawn = kind() === "chats" ? [] : props.trails.flatMap((t) => t.models);
    return [
      ...(listsChats() ? (ready(models) ?? []) : [])
        .filter((m) => !m.member && (used.has(m.id) || m.id === shown.model))
        .map((m) => ({ ...m, family: family(m) })),
      ...[...new Set(drawn)].map((id) => {
        const m = media.data?.find((m) => m.id === id);
        return {
          id,
          name: modelName(id),
          family: id.startsWith("cloud/") ? "Cloud" : (m?.familyName ?? "Other"),
          caps: m?.capabilities,
        };
      }),
    ];
  };
  const showModels = () => choices().length > 1 || !!shown.model;
  // What only one kind can say is offered while it is listed alone.
  const toggles = () => {
    const some = (has: (t: Trail) => boolean) => kind() !== "chats" && props.trails.some(has);
    const toggle = (key: "media" | "pinned" | "videos", title: string, label: string) => ({
      title,
      value: shown[key] ? "yes" : "",
      options: [{ value: "yes", label }],
      onChange: (v: string) => setShown({ [key]: !!v }),
    });
    return [
      ...(kind() === "chats" && (facets()?.hasMedia || shown.media)
        ? [toggle("media", "Media", "Has Media")]
        : []),
      ...(facets()?.hasPinned || some((t) => t.pinned) || shown.pinned
        ? [toggle("pinned", "Pinned", "Pinned")]
        : []),
      ...(kind() === "iterate" && (some((t) => t.videos) || shown.videos)
        ? [toggle("videos", "Videos", "Has Videos")]
        : []),
    ];
  };
  const filters = () => +shown.media + +shown.videos + +shown.pinned + +!!shown.model;
  const hasFilters = () => showModels() || toggles().length > 0;
  // One ticked before a search or filter left it out is neither counted nor deleted while it is.
  const picked = createMemo(() => ticked(entries(), selected()));
  const pickedCount = () => picked().chats.length + picked().trails.length;
  const remove = useRemoveSelected();
  onCleanup(exitSelecting);
  return (
    <SidebarList
      label="Chats"
      place="chat:list"
      onRefresh={() => {
        // Read for as long as Radiance isn't answering, which the pull doesn't wait for.
        void queryClient.invalidateQueries({ queryKey: assistantKeys.models });
        return Promise.all(
          [chatKeys.all, keys.sets].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        );
      }}
      start={
        <Show when={choice()}>
          <ShowMenu value={kind()} options={KINDS} onChange={(v) => showKind(v as Kind)} />
        </Show>
      }
      search={
        <SearchField
          class="min-w-0 flex-1"
          label="Search Chats"
          // Beside the Show menu the row has no room for the label whole.
          placeholder={choice() ? "Search" : undefined}
          ref={(el) => (searchField = el)}
          value={typed()}
          onChange={search}
        />
      }
      sort={
        <SortMenu
          groups={SORTS[kind()]}
          value={sort()}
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
          <Show when={showModels()}>
            <ModelChoices
              value={shown.model}
              models={choices()}
              onChange={(model) => setShown({ model })}
            />
          </Show>
          <Show when={toggles().length}>
            <FilterFacets facets={toggles()} />
          </Show>
        </FilterPopup>
      }
      primary={<New kind={kind()} />}
      footer={
        <Show when={selecting()}>
          {/* Held above the keyboard, or clear of the home indicator, while the list scrolls with the window. */}
          <div class="pointer-events-none sticky bottom-(--kb) z-(--layer-raised) pb-[max(--spacing(3),calc(env(safe-area-inset-bottom)-var(--kb)))]">
            <SelectionBar
              inline
              count={pickedCount()}
              onExit={exitSelecting}
              total={entries().length}
              onAll={() => setSelected(everyId(entries()))}
            >
              <Show when={pickedCount()}>
                <Button
                  variant="ghost"
                  size="sm"
                  label="Delete"
                  class="shrink-0"
                  tone="danger"
                  disabled={
                    picked().chats.some((c) => c.status === "running") ||
                    picked().trails.some((t) => trailWriting(t.ref))
                  }
                  onClick={() => remove(picked())}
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
        <Rows
          chats={listsChats() ? chats : undefined}
          entries={entries()}
          loading={props.loading && kind() !== "chats"}
          sort={sort()}
          filtered={!!q() || !!filters()}
          empty={kind() === "iterate" ? "No Sessions" : "No Chats"}
        />
      </Loading>
    </SidebarList>
  );
}

/** Deletes what is ticked, each kind asked as its own menu asks, and both at once where both are. */
function useRemoveSelected() {
  const chats = useRemoveChats();
  const discard = useDiscard();
  return (picked: { chats: ChatConversation[]; trails: Trail[] }) => {
    if (!picked.trails.length) return void setDeleting(picked.chats);
    if (!picked.chats.length) return discard.trails(picked.trails, finished);
    confirmAction({
      title: `Delete ${count(picked.chats.length, "Chat")} & ${count(picked.trails.length, "Session")}`,
      action: "Delete",
      body: "Delete the chats with their messages, and every picture in the sessions? Results the chats made stay in your gallery. This can't be undone.",
      danger: true,
      run: () => {
        chats(picked.chats);
        discard.now(picked.trails, finished);
      },
    });
  };
}
