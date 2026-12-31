// The assistant's text models, and what it writes in the background for an item or an Iterate step,
// which its events bring.
import type { QueryClient } from "@tanstack/query-core";

import { api, StudioError } from "../../api/client.ts";
import type {
  AssistantNextStepsWritten,
  AssistantRecreation,
  AssistantTrailStepWritten,
  StudioEvent,
  StudioEventMap,
  StudioEventName,
  StudioResponse,
} from "../../api/types.gen.ts";
import { invalidate } from "../cache/lists.ts";
import { queryOptions } from "../cache/options.ts";
import { untilRadianceAnswers } from "../cache/queries.ts";

/** An item's next steps for a mode: written, still being written (202), or why they weren't. */
export type NextSteps =
  | StudioResponse<"GET /api/assistant/next-steps/{id}">
  | AssistantNextStepsWritten;
/** A prompt recreating an item on a model: written, still being written (202), or why it wasn't. */
export type Recreation = StudioResponse<"GET /api/assistant/recreate/{id}"> | AssistantRecreation;
export const assistantKeys = {
  /** The changes or ideas a menu offers, by what they are asked for. */
  choices: (asked: readonly unknown[]) => ["assistant", ...asked],
  models: ["assistant", "models"],
  nextSteps: (id: number, mode: string, context = "") =>
    ["assistant", "next-steps", id, mode, context] as const,
  recreation: (id: number, model: string) => ["assistant", "recreation", id, model],
  /** The LoRAs that suit a written prompt on a model. */
  suitedLoras: (model: string, prompt: string) => ["assistant", "suited-loras", model, prompt],
  trailStep: (trail: string, key: string) => ["assistant", "trail-step", trail, key],
} as const;

export const assistantQueries = {
  /**
   * The text models. An answer without Radiance's shows the cloud models it has, unless a whole list
   * is held, and counts as Radiance not answering, so it is asked for again until it does.
   */
  models: () =>
    queryOptions({
      queryFn: async ({ client }): Promise<StudioResponse<"GET /api/assistant/models">> => {
        const answer = await api.request("GET /api/assistant/models");
        if (!answer.unavailable) return answer;
        const held = client.getQueryData<typeof answer>(assistantKeys.models);
        if (!held || held.unavailable) client.setQueryData(assistantKeys.models, answer);
        throw new StudioError("GET /api/assistant/models", 424, "Radiance isn't answering");
      },
      queryKey: assistantKeys.models,
      retry: untilRadianceAnswers,
      // One without Radiance's models is always stale, so a reader that mounts takes up the asking
      // again if it had stopped, as it does with nothing reading the query. The app's shared reader
      // never ends, so once a page has made it the asking goes on until Radiance answers.
      staleTime: (query) => (query.state.data?.unavailable ? 0 : Infinity),
    }),
  /**
   * An item's next steps for a mode. Their event can fill them before the answer that they are being
   * written. A speculative ask, made before any menu is about to open, never loads a Radiance chat model.
   */
  nextSteps: (id: number, mode: string, context = "", speculative = false) => {
    const clean = context.trim();
    const key = assistantKeys.nextSteps(id, mode, clean);
    return queryOptions({
      queryFn: async ({ client }): Promise<NextSteps> => {
        const writes = () => client.getQueryState(key)?.dataUpdateCount;
        const before = writes();
        const answer = await api.request("GET /api/assistant/next-steps/{id}", {
          params: { id: String(id) },
          query: {
            context: clean || undefined,
            mode: mode || undefined,
            speculative: speculative ? "1" : undefined,
          },
        });
        const filled = client.getQueryData<NextSteps>(key);
        // What came meanwhile is the outcome, even over older steps this answer still held. A failure
        // held from before is being written again.
        const outcome = filled && !("status" in filled);
        const came = outcome && writes() !== before;
        const held = outcome && !("error" in filled) && "status" in answer;
        return came || held ? filled : answer;
      },
      queryKey: key,
    });
  },
  /** A prompt recreating an item on a model. Its event can fill it before the answer that it is being written. */
  recreation: (id: number, model: string) =>
    queryOptions({
      queryFn: async ({ client }): Promise<Recreation> => {
        const answer = await api.request("GET /api/assistant/recreate/{id}", {
          params: { id: String(id) },
          query: { model },
        });
        const filled = client.getQueryData<Recreation>(assistantKeys.recreation(id, model));
        return !("status" in answer) || !filled || "status" in filled ? answer : filled;
      },
      queryKey: assistantKeys.recreation(id, model),
    }),
  /**
   * An Iterate step this page asked for, null until its event brings the outcome. Only a gap in the
   * events asks again, which leaves the outcome unknown.
   */
  trailStep: (trail: string, key: string) =>
    queryOptions<AssistantTrailStepWritten | null>({
      initialData: null,
      queryFn: () => {
        throw new Error("Studio lost touch with this step. Check Iterate before sending it again.");
      },
      queryKey: assistantKeys.trailStep(trail, key),
      retry: false,
      staleTime: Infinity,
    }),
};

/** Reads again the models, which depend on whether the account may use uncensored ones, and which name the default. */
const modelsChanged = (_payload: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: assistantKeys.models });

const handlers: {
  [K in StudioEventName]?: (payload: StudioEventMap[K], client: QueryClient) => void;
} = {
  "account.changed": modelsChanged,
  // Next steps written in the background fill the viewer's menus, or say why they can't.
  "assistant.next-steps": (written, client) =>
    client.setQueryData<NextSteps>(
      assistantKeys.nextSteps(written.mediaId, written.mode, written.context ?? ""),
      written,
    ),
  // A prompt written in the background to recreate an item, or why it couldn't be.
  "assistant.recreation": (written, client) =>
    client.setQueryData<Recreation>(
      assistantKeys.recreation(written.mediaId, written.model),
      written,
    ),
  // An Iterate step written in the background and queued, or why it couldn't be. Its jobs' own
  // events show it on the account's other pages.
  "assistant.trail-step": (written, client) =>
    client.setQueryData<AssistantTrailStepWritten | null>(
      assistantKeys.trailStep(written.trail, written.key),
      written,
    ),
  // What was suggested before a change to their Taste may name what they now never want. Studio leaves
  // that out as it is read again; one still being written waits for its event.
  "taste.changed": ({ action }, client) => {
    if (action !== "preferences") return;
    const offered = client.getQueryCache().findAll({
      predicate: ({ queryKey: [area, kind], state }) =>
        area === "assistant" &&
        ["ideas", "next-steps", "recreation", "suggest"].includes(kind as string) &&
        state.data !== undefined &&
        !("status" in (state.data as object)),
    });
    for (const query of offered) {
      // An open menu's are asked for again, not only marked as old, so none it held stays on show.
      if (query.isActive()) void client.resetQueries({ exact: true, queryKey: query.queryKey });
      else client.removeQueries({ exact: true, queryKey: query.queryKey });
    }
  },
  "group.changed": modelsChanged,
  "group.default": modelsChanged,
  "settings.work": modelsChanged,
};

export function applyAssistantEvent(client: QueryClient, event: StudioEvent) {
  const handle = handlers[event.type] as
    | ((payload: unknown, client: QueryClient) => void)
    | undefined;
  handle?.(event.payload, client);
}
