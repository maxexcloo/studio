import { useQuery } from "@tanstack/solid-query";
import { BookOpen, RefreshCw } from "lucide";
import { createSignal } from "solid-js";

import { StudioError } from "../../../api/client";
import type { AssistantNextStep, StoreMedia } from "../../../api/types.gen";
import { assistantKeys, assistantQueries, type NextSteps } from "../../../data/prompts/assistant";
import { persisted } from "../../../lib/saved/persisted";
import { queryClient, ready } from "../../../queries/client/client";
import { askAssistant, useAssistantModel } from "../../../queries/models/assistant";
import { askText } from "../../../ui/dialogs/dialogs";
import { Spinner } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { toast } from "../../../ui/notices/toast";

export type Mode = "edit" | "recreate" | "motion";
type Written = Exclude<NextSteps, { status: string }> & { steps?: AssistantNextStep[] };

/** The person's direction per item, shared across suggestions, Animate, Edit and Recreate. */
const [guidance, saveGuidance] = persisted<{ items: Record<number, string> }>("guidance", {
  items: {},
});
// The most items whose direction is kept; the oldest items (lowest IDs) go first.
const MAX_GUIDED = 200;
export const itemContext = (id: number) => guidance.items[id] ?? "";
const setItemContext = (id: number, text: string) => {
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
/** The mode Studio writes a menu's suggestions under: a video's changes are unnarrowed. */
const answerMode = (m: StoreMedia, mode: Mode) =>
  mode === "motion" ? "animate" : m.kind === "image" ? mode : "";

/**
 * The assistant's suggestions for an item's Edit, Recreate and Animate menus (`next-steps`), asked
 * for ahead as the item shows (`prepare`) and again when a menu is about to open (`want`). Studio writes them in the background and its
 * `assistant.next-steps` event fills them in; Refresh asks for others, and Guide… adds direction shared with future runs. `pick` runs a chosen one.
 */
export function useSuggestions(pick: (mode: Mode, m: StoreMedia, request: string) => void) {
  const writer = useAssistantModel();
  const on = () => !!writer();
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
    assistantKeys.nextSteps(m.id, answerMode(m, mode), context ?? "");
  const query = useQuery(() => {
    const w = wanted();
    const options = w
      ? assistantQueries.nextSteps(w.m.id, answerMode(w.m, w.mode), contextOf(w.m))
      : assistantQueries.nextSteps(0, "");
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
    // A video has no Edit of its own to suggest for.
    if (m.kind !== "image" && mode === "edit") return;
    // Kept even before the writer has loaded, so the menu fills once it has.
    if (w?.m.id !== m.id || w.mode !== mode) setWanted({ m, mode });
  };
  // Every menu's suggestions for the item shown (a video has no Edit's), so they are written
  // before a menu opens. Steps being written wait for their event rather than asking again.
  const prepare = (m: StoreMedia) => {
    if (!on()) return;
    const modes: Mode[] =
      m.kind === "image" ? ["motion", "edit", "recreate"] : ["motion", "recreate"];
    for (const mode of modes)
      void queryClient.prefetchQuery({
        ...assistantQueries.nextSteps(m.id, answerMode(m, mode), contextOf(m), true),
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
          : "No Suggestions";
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
          description: "Notes to steer its suggestions.",
          icon: <Icon of={BookOpen} />,
          hint: itemContext(m.id) ? "Set" : undefined,
          disabled: busy,
          onSelect: () =>
            askText({
              title: "Guide Suggestions & Runs",
              label: "Context & Direction",
              action: "Apply",
              placeholder: "Mood, action, style or direction for suggestions, animation & edits",
              hint: "Also carries into Animate, Edit and Recreate for this item.",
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
  /** The first motion idea already written for an item, if any. */
  const motionIdea = (m: StoreMedia) => {
    const data = queryClient.getQueryData<NextSteps>(key(m, "motion"));
    return written(data) ? (data.motion?.[0]?.request ?? "") : "";
  };
  return { items, motionIdea, prepare, want };
}
