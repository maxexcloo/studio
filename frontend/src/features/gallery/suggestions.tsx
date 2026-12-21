import { useQuery } from "@tanstack/solid-query";
import { PenLine, RefreshCw } from "lucide";
import { createSignal } from "solid-js";

import type { ChatNextStep, StoreMedia } from "../../api/types.gen";
import { chatKeys, chatQueries, type NextSteps } from "../../data/plugins/chat/queries";
import { queryClient, ready } from "../../queries/client";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";

export type Mode = "edit" | "recreate" | "motion";
type Written = Exclude<NextSteps, { status: string }> & { steps?: ChatNextStep[] };

/** User-supplied direction per item, shared across suggestions, Animate, Edit and Recreate. */
const [guidance, setGuidance] = createSignal<Record<number, string>>({});
export const itemContext = (id: number) => guidance()[id] ?? "";
export const setItemContext = (id: number, text: string) =>
  setGuidance((all) => {
    const clean = text.trim();
    if (!clean) {
      const { [id]: _, ...rest } = all;
      return rest;
    }
    return { ...all, [id]: clean };
  });
export const joinContext = (...parts: (string | undefined)[]) =>
  parts
    .map((p) => p?.trim())
    .filter(Boolean)
    .join("\n") || undefined;

/** Steps that were written, rather than still being written or failed. */
const written = (data?: NextSteps): data is Written =>
  !!data && !("status" in data) && !("error" in data);
/** Motion ideas come with an image's unnarrowed answer, as a video's changes do. */
const answerMode = (m: StoreMedia, mode: Mode) =>
  mode === "motion" || m.kind !== "image" ? "" : mode;

/**
 * The assistant's suggestions for an item's Edit, Recreate and Animate menus (`next-steps`), asked
 * for ahead as the item shows (`prepare`) and again when a menu is about to open (`want`). Studio writes them in the background and its
 * `chat.next-steps` event fills them in; Refresh asks for others, and Guide… adds direction shared with future runs. `pick` runs a chosen one.
 */
export function useSuggestions(
  pick: (mode: Mode, m: StoreMedia, request: string) => void,
  surfaceContext?: (m: StoreMedia) => string | undefined,
) {
  const me = useMe(),
    writer = useAssistantModel();
  const on = () => hasPlugin(me, "chat") && !!writer();
  // The menu last about to open; one shows at a time.
  const [wanted, setWanted] = createSignal<{ m: StoreMedia; mode: Mode }>();
  const [refreshing, setRefreshing] = createSignal(false);
  const key = (m: StoreMedia, mode: Mode) => chatKeys.nextSteps(m.id, answerMode(m, mode));
  const contextOf = (m: StoreMedia) => joinContext(surfaceContext?.(m), itemContext(m.id));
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
      retry: false,
    };
  });
  const want = (mode: Mode, m: StoreMedia) => {
    const w = wanted();
    // A video's only suggestions are Recreate's.
    if (m.kind !== "image" && mode !== "recreate") return;
    if (on() && (w?.m.id !== m.id || w.mode !== mode)) setWanted({ m, mode });
  };
  // Every menu's suggestions for the item shown, so they are written before a menu opens; steps
  // being written wait for their event rather than asking again.
  const prepare = (m: StoreMedia) => {
    if (!on()) return;
    const modes: Mode[] = m.kind === "image" ? ["edit", "recreate", "motion"] : ["recreate"];
    const ctx = contextOf(m);
    for (const mode of modes)
      void queryClient.prefetchQuery({
        ...chatQueries.nextSteps(m.id, answerMode(m, mode), ctx),
        staleTime: 10 * 60 * 1000,
        retry: false,
      });
  };
  const refresh = (m: StoreMedia, mode: Mode, context = contextOf(m)) => {
    setRefreshing(true);
    const k = key(m, mode);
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
            steps: d.steps,
            motion: d.motion,
          }),
        (e: Error) => void toast.error(e.message),
      )
      .finally(() => setRefreshing(false));
  };
  /** The menu's suggestions, or one greyed line saying why there are none, and its Guide / Refresh. */
  const items = (mode: Mode, m: StoreMedia): { options: MenuItem[]; refresh: MenuItem[] } => {
    const w = wanted();
    if (!on() || w?.m.id !== m.id || w.mode !== mode) return { options: [], refresh: [] };
    // A failed request reads as its message here; reading its data would throw to the page.
    const data = ready(query) as NextSteps | undefined;
    const steps = written(data) ? ((mode === "motion" ? data.motion : data.steps) ?? []) : [];
    const failed =
      data && "error" in data
        ? data.error
        : query.isError
          ? (query.error as Error).message
          : undefined;
    const status = steps.length
      ? undefined
      : refreshing() || (data ? "status" in data : !failed)
        ? "Loading…"
        : (failed ?? "No suggestions.");
    const options: MenuItem[] = status
      ? [{ label: status, disabled: true }]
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
          icon: <Icon of={PenLine} />,
          hint: itemContext(m.id) ? "Set" : undefined,
          disabled: refreshing(),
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
                refresh(m, mode, joinContext(surfaceContext?.(m), text));
              },
            }),
        },
        {
          label: "Refresh",
          icon: <Icon of={RefreshCw} />,
          disabled: refreshing(),
          keepOpen: true,
          onSelect: () => refresh(m, mode),
        },
      ],
    };
  };
  return { items, prepare, want };
}
