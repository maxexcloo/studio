import { useQuery } from "@tanstack/solid-query";
import { RefreshCw } from "lucide";
import { createSignal } from "solid-js";
import { toast } from "solid-sonner";

import { api } from "../../api/client";
import type { ChatNextStep, StoreMedia } from "../../api/types.gen";
import { chatKeys, type NextSteps } from "../../data/plugins/chat/queries";
import { queryClient } from "../../queries/client";
import { askAssistant, useAssistantModel } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { ready } from "./menu-parts";

export type Mode = "edit" | "recreate" | "motion";
type Written = Exclude<NextSteps, { status: string }> & { steps?: ChatNextStep[] };

/** Steps that were written, rather than still being written or failed. */
const written = (data?: NextSteps): data is Written =>
  !!data && !("status" in data) && !("error" in data);
/** Motion ideas come with an image's unnarrowed answer, as a video's changes do. */
const narrowed = (m: StoreMedia, mode: Mode) =>
  mode === "motion" || m.kind !== "image" ? "" : mode;

/**
 * The assistant's suggestions for an item's Edit, Recreate and Animate menus (`next-steps`), asked
 * for when a menu is about to open (`want`). Studio writes them in the background and its
 * `chat.next-steps` event fills them in; Refresh asks for others. `pick` runs a chosen one.
 */
export function useSuggestions(pick: (mode: Mode, m: StoreMedia, request: string) => void) {
  const me = useMe(),
    writer = useAssistantModel();
  const on = () => hasPlugin(me, "chat") && !!writer();
  // The menu last about to open; one shows at a time.
  const [wanted, setWanted] = createSignal<{ m: StoreMedia; mode: Mode }>();
  const [refreshing, setRefreshing] = createSignal(false);
  const key = (m: StoreMedia, mode: Mode) => chatKeys.nextSteps(m.id, narrowed(m, mode));
  const query = useQuery(() => {
    const w = wanted();
    const k = w ? key(w.m, w.mode) : chatKeys.nextSteps(0, "");
    return {
      queryKey: k,
      enabled: !!w && on(),
      queryFn: async ({ queryKey, signal }: { queryKey: unknown[]; signal: AbortSignal }) => {
        const [, , , id, mode] = queryKey as [string, string, string, number, string];
        const answer = await api.request("GET /api/plugins/chat/next-steps/{id}", {
          params: { id: String(id) },
          query: { mode: mode || undefined },
          signal,
        });
        // Their event can arrive before the answer that they are being written.
        const filled = queryClient.getQueryData<NextSteps>(queryKey);
        return "status" in answer && written(filled) ? filled : answer;
      },
      // Steps still being written wait for their event; failed ones are asked for again.
      staleTime: written(queryClient.getQueryData<NextSteps>(k)) ? 10 * 60 * 1000 : 0,
      retry: false,
    };
  });
  const want = (mode: Mode, m: StoreMedia) => {
    const w = wanted();
    // A video's only suggestions are Recreate's.
    if (m.kind !== "image" && mode !== "recreate") return;
    if (on() && (w?.m.id !== m.id || w.mode !== mode)) setWanted({ m, mode });
  };
  const refresh = (m: StoreMedia, mode: Mode) => {
    setRefreshing(true);
    const k = key(m, mode);
    askAssistant({
      action: "next-steps",
      model: writer(),
      mediaId: m.id,
      mode: narrowed(m, mode) || undefined,
    })
      .then(
        (d) =>
          queryClient.setQueryData<NextSteps>(k, {
            mediaId: m.id,
            mode: narrowed(m, mode),
            steps: d.steps,
            motion: d.motion,
          }),
        (e: Error) => void toast.error(e.message),
      )
      .finally(() => setRefreshing(false));
  };
  /** The menu's suggestions, or one greyed line saying why there are none, and its Refresh. */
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
      : steps.map((s) => ({ label: s.label, onSelect: () => pick(mode, m, s.request) }));
    return {
      options,
      refresh: [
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
  return { items, want };
}
