import { useQuery } from "@tanstack/solid-query";
import { createEffect, createSignal } from "solid-js";

import { api } from "../../api/client";
import type { ChatNextStep, StoreMedia } from "../../api/types.gen";
import { chatKeys, type NextSteps } from "../../data/plugins/chat/queries";
import { queryClient } from "../../queries/client";
import { hasPlugin, useMe } from "../../queries/settings";
import type { MenuItem } from "../../ui/menu";
import type { useItemActions } from "../gallery/actions";

type Mode = "edit" | "recreate" | "motion";
type Written = Exclude<NextSteps, { status: string }> & { steps?: ChatNextStep[] };

/** Steps that were written, rather than still being written or failed. */
const written = (data?: NextSteps): data is Written =>
  !!data && !("status" in data) && !("error" in data);

/**
 * The assistant's suggestions for an item's Edit, Recreate and Animate menus (`next-steps`), each
 * asked for when its menu is about to open (`want`, on hover, focus or press). Studio writes them in
 * the background and its `chat.next-steps` event fills them in. Motion ideas come with an image's
 * unnarrowed answer.
 */
export function useNextSteps(
  item: () => StoreMedia,
  actions: () => Pick<ReturnType<typeof useItemActions>, "change" | "motion">,
) {
  const me = useMe();
  const [wanted, setWanted] = createSignal<ReadonlySet<Mode>>(new Set());
  createEffect(
    () => item().id,
    () => void setWanted(new Set<Mode>()),
  );
  const query = (mode: Mode) =>
    useQuery(() => {
      const m = item(),
        narrowed = mode === "motion" || m.kind !== "image" ? "" : mode,
        key = chatKeys.nextSteps(m.id, narrowed);
      return {
        queryKey: key,
        enabled:
          wanted().has(mode) &&
          hasPlugin(me, "chat") &&
          !m.deletedAt &&
          (mode !== "motion" || m.kind === "image"),
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const answer = await api.request("GET /api/plugins/chat/next-steps/{id}", {
            params: { id: String(m.id) },
            query: { mode: narrowed || undefined },
            signal,
          });
          // Their event can arrive before the answer that they are being written.
          const filled = queryClient.getQueryData<NextSteps>(key);
          return "status" in answer && written(filled) ? filled : answer;
        },
        // Steps still being written wait for their event; failed ones are asked for again.
        staleTime: written(queryClient.getQueryData<NextSteps>(key)) ? 10 * 60 * 1000 : 0,
        retry: false,
      };
    });
  const queries = { edit: query("edit"), recreate: query("recreate"), motion: query("motion") };
  const want = (mode: Mode) => {
    if (!wanted().has(mode)) setWanted(new Set([...wanted(), mode]));
  };
  const items = (mode: Mode, m: StoreMedia): MenuItem[] => {
    const data = queries[mode].data as NextSteps | undefined;
    if (!written(data)) return [];
    const steps = (mode === "motion" ? data.motion : data.steps) ?? [];
    return steps.map((s, i) => ({
      divider: i === 0,
      section: i === 0 ? "Suggestions" : undefined,
      label: s.label,
      onSelect: () =>
        mode === "motion" ? actions().motion(m, s.request) : actions().change(m, s.request),
    }));
  };
  return { items, want };
}
