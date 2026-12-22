import { useQuery } from "@tanstack/solid-query";
import { PenLine, RefreshCw } from "lucide";
import { createSignal } from "solid-js";

import { StudioError } from "../../api/client";
import type { ChatNextStep, StoreMedia } from "../../api/types.gen";
import { chatKeys, chatQueries, type NextSteps } from "../../data/plugins/chat/queries";
import { persisted } from "../../lib/persisted";
import { queryClient, ready } from "../../queries/client";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { askText } from "../../ui/dialogs";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";

export type Mode = "edit" | "recreate" | "motion";
type Written = Exclude<NextSteps, { status: string }> & { steps?: ChatNextStep[] };

/** The person's direction per item, shared across suggestions, Animate, Edit and Recreate. */
const [guidance, saveGuidance] = persisted<{ items: Record<number, string> }>("guidance", {
  items: {},
});
// The most items whose direction is kept; the oldest items (lowest IDs) go first.
const MAX_GUIDED = 200;
export const itemContext = (id: number) => guidance.items[id] ?? "";
export const setItemContext = (id: number, text: string) => {
  const { [id]: _, ...rest } = guidance.items;
  const clean = text.trim();
  const kept = Object.entries(rest).slice(clean ? 1 - MAX_GUIDED : -MAX_GUIDED);
  saveGuidance({ items: { ...Object.fromEntries(kept), ...(clean && { [id]: clean }) } });
};

/** How long a cloud model rests after a blip, after which suggestions are asked for again. */
const retryAfter = 30_000;

/** Steps that were written, rather than still being written or failed. */
const written = (data?: NextSteps): data is Written =>
  !!data && !("status" in data) && !("error" in data);
/** The mode Studio writes a menu's suggestions under: a video's only ones are unnarrowed. */
const answerMode = (m: StoreMedia, mode: Mode) =>
  m.kind !== "image" ? "" : mode === "motion" ? "animate" : mode;

/**
 * The assistant's suggestions for an item's Edit, Recreate and Animate menus (`next-steps`), asked
 * for ahead as the item shows (`prepare`) and again when a menu is about to open (`want`). Studio writes them in the background and its
 * `chat.next-steps` event fills them in; Refresh asks for others, and Guide… adds direction shared with future runs. `pick` runs a chosen one.
 */
export function useSuggestions(pick: (mode: Mode, m: StoreMedia, request: string) => void) {
  const me = useMe(),
    writer = useAssistantModel();
  const on = () => hasPlugin(me, "chat") && !!writer();
  // The menu last about to open; one shows at a time.
  const [wanted, setWanted] = createSignal<{ m: StoreMedia; mode: Mode }>();
  const [refreshing, setRefreshing] = createSignal<ReadonlySet<string>>(new Set());
  const slotOf = (id: number, mode: Mode) => `${id}:${mode}`;
  const isRefreshing = (id: number, mode: Mode) => refreshing().has(slotOf(id, mode));
  const setSlotRefreshing = (id: number, mode: Mode, busy: boolean) =>
    setRefreshing((all) => {
      const next = new Set(all);
      const slot = slotOf(id, mode);
      if (busy) next.add(slot);
      else next.delete(slot);
      return next;
    });
  // Studio adds the item's own context (its chat, Dream card or trail), so only Guide text keys them.
  const contextOf = (m: StoreMedia) => itemContext(m.id) || undefined;
  const key = (m: StoreMedia, mode: Mode, context = contextOf(m)) =>
    chatKeys.nextSteps(m.id, answerMode(m, mode), context ?? "");
  const query = useQuery(() => {
    const w = wanted();
    const options = w
      ? chatQueries.nextSteps(w.m.id, answerMode(w.m, w.mode), contextOf(w.m))
      : chatQueries.nextSteps(0, "");
    return {
      ...options,
      enabled: !!w && on(),
      // Steps still being written wait for their event; failed ones are asked for again.
      staleTime: written(queryClient.getQueryData<NextSteps>(options.queryKey))
        ? 10 * 60 * 1000
        : 0,
      // While no model can write them yet, they are asked for again once the cloud model has rested.
      retry: (count: number, error: Error) =>
        count < 10 && error instanceof StudioError && error.status === 503,
      retryDelay: retryAfter,
      refetchInterval: (q: { state: { data?: NextSteps } }) => {
        const data = q.state.data;
        return data && "retry" in data && data.retry ? retryAfter : false;
      },
    };
  });
  const want = (mode: Mode, m: StoreMedia) => {
    const w = wanted();
    // A video's only suggestions are Recreate's.
    if (m.kind !== "image" && mode !== "recreate") return;
    // Kept even before the writer has loaded, so the menu fills once it has.
    if (w?.m.id !== m.id || w.mode !== mode) setWanted({ m, mode });
  };
  // Every menu's suggestions for the item shown (a video has only Recreate's), so they are written
  // before a menu opens. Steps being written wait for their event rather than asking again.
  const prepare = (m: StoreMedia) => {
    if (!on()) return;
    const modes: Mode[] = m.kind === "image" ? ["motion", "edit", "recreate"] : ["recreate"];
    for (const mode of modes)
      void queryClient.prefetchQuery({
        ...chatQueries.nextSteps(m.id, answerMode(m, mode), contextOf(m), true),
        staleTime: 10 * 60 * 1000,
        retry: false,
      });
  };
  const refresh = (m: StoreMedia, mode: Mode, context = contextOf(m)) => {
    setSlotRefreshing(m.id, mode, true);
    const k = key(m, mode, context);
    askAssistant({
      action: "next-steps",
      context,
      model: writer(),
      mediaId: m.id,
      mode: answerMode(m, mode) || undefined,
    })
      .then(
        (d) =>
          queryClient.setQueryData<NextSteps>(k, {
            mediaId: m.id,
            mode: answerMode(m, mode),
            context: context || undefined,
            steps: d.steps,
            motion: d.motion,
          }),
        (e: Error) => void toast.error(e.message),
      )
      .finally(() => setSlotRefreshing(m.id, mode, false));
  };
  /** The menu's suggestions or a greyed status line (none when they failed), and its Guide / Refresh. */
  const items = (mode: Mode, m: StoreMedia): { options: MenuItem[]; refresh: MenuItem[] } => {
    const w = wanted();
    if (!on() || w?.m.id !== m.id || w.mode !== mode) return { options: [], refresh: [] };
    // Reading a failed request's data would throw to the page. A failure shows no line, as its
    // reason is no use in a menu; Refresh asks again.
    const data = ready(query) as NextSteps | undefined;
    const steps = written(data) ? ((mode === "motion" ? data.motion : data.steps) ?? []) : [];
    const failed = (!!data && "error" in data) || query.isError;
    const busy = isRefreshing(m.id, mode);
    const status =
      steps.length || (failed && !busy)
        ? undefined
        : busy || !data || "status" in data
          ? "Loading…"
          : "No suggestions.";
    const options: MenuItem[] = status
      ? [{ label: status, icon: status === "Loading…" ? <Spinner /> : undefined, disabled: true }]
      : steps.map((s) => ({
          label: s.label,
          description: s.brief || undefined,
          onSelect: () => pick(mode, m, s.request),
        }));
    return {
      options,
      refresh: [
        {
          label: "Guide…",
          description: "Notes on this item that steer its suggestions.",
          icon: <Icon of={PenLine} />,
          hint: itemContext(m.id) ? "Set" : undefined,
          disabled: busy,
          onSelect: () =>
            askText({
              title: "Guide Suggestions & Runs",
              label: "Context & Direction",
              action: "Apply",
              placeholder: "Mood, action, style or direction for suggestions, animation & edits",
              hint: "Also carries into Animate, Edit and Recreate for this item. Leave blank to clear.",
              initial: itemContext(m.id),
              long: true,
              optional: true,
              run: (text) => {
                setItemContext(m.id, text);
                // The open menu's suggestions are written under it now, the others as their menus open.
                refresh(m, mode, text.trim() || undefined);
              },
            }),
        },
        {
          label: "Refresh",
          description: "Writes a new set of suggestions.",
          icon: busy ? <Spinner /> : <Icon of={RefreshCw} />,
          disabled: busy,
          keepOpen: true,
          onSelect: () => refresh(m, mode),
        },
      ],
    };
  };
  /** The first motion idea already written for an image, if any. */
  const motionIdea = (m: StoreMedia) => {
    const data = queryClient.getQueryData<NextSteps>(key(m, "motion"));
    return written(data) ? (data.motion?.[0]?.request ?? "") : "";
  };
  return { items, motionIdea, prepare, want };
}
