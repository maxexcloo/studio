import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";

import type { MediaItem } from "../../../shared/media";
import {
  type Change,
  type ChangeAction,
  type ChangeRequest,
  type ImageChangeAction,
  type ImageInspection,
  type NextStep,
  type ResultSuggestionMenus,
  type Suggestions,
} from "../../../shared/suggestions.ts";
import { post } from "../../api.ts";

// An empty saved read becomes stale so a later opening can find newly prepared ideas.
const cached = {
  staleTime: (query: { state: { data?: Suggestions<unknown> } }) =>
    query.state.data?.suggestions.length ? 10 * 60_000 : 0,
} as const;

/** Every suggestion list, which taste and preference changes make stale. */
export const suggestionsKey = ["suggestions"] as const;

/** The result a suggestion is for; imports and uploads have no job. */
type Result = Pick<MediaItem, "id" | "jobId">;
const resultIds = ({ id, jobId }: Result) => ({ jobId, itemId: id });
export const resultSuggestionsKey = (id: string) => [...suggestionsKey, "result", id] as const;

/** A finished image's next steps; `fresh` asks for different ones than those saved with it. */
export const askNextSteps = (
  result: Result,
  fresh = false,
  prompt?: string,
  action?: ImageChangeAction,
  signal?: AbortSignal,
  savedOnly = false,
) =>
  post<Suggestions<NextStep>>(
    "/api/suggestions",
    {
      surface: "viewer",
      ...resultIds(result),
      fresh,
      prompt,
      action,
      ...(savedOnly ? { savedOnly } : { includeMenus: true }),
    },
    signal,
  );

/** A finished image's next steps, which the viewer's Suggestions offers. */
export const nextStepsQuery = (result: Result, prompt?: string, action?: ImageChangeAction) =>
  queryOptions({
    queryKey: [...resultSuggestionsKey(result.id), "viewer", result.jobId, prompt, action],
    queryFn: ({ signal }) => askNextSteps(result, false, prompt, action, signal, true),
    ...cached,
  });

/** What could happen when a finished image is animated; `fresh` asks for different ideas. */
export const askMotionIdeas = (
  result: Result,
  fresh = false,
  signal?: AbortSignal,
  savedOnly = false,
) =>
  post<Suggestions<NextStep>>(
    "/api/suggestions",
    {
      surface: "animate",
      ...resultIds(result),
      fresh,
      ...(savedOnly ? { savedOnly } : { includeMenus: true }),
    },
    signal,
  );

/** A finished image's motion ideas, which Animate's Custom Animation offers. */
export const motionIdeasQuery = (result: Result) =>
  queryOptions({
    queryKey: [...resultSuggestionsKey(result.id), "animate", result.jobId],
    queryFn: ({ signal }) => askMotionIdeas(result, false, signal, true),
    ...cached,
  });

export const preparedResultMenusQuery = (result: Result) =>
  queryOptions({
    queryKey: [...resultSuggestionsKey(result.id), "prepared", result.jobId],
    queryFn: ({ signal }) =>
      post<Suggestions<NextStep>>(
        "/api/suggestions",
        { surface: "viewer", ...resultIds(result), savedOnly: true, includeMenus: true },
        signal,
      ),
    ...cached,
  });

export const resultMenuKeys = (result: Result) =>
  ({
    viewer: nextStepsQuery(result).queryKey,
    edit: nextStepsQuery(result, undefined, "edit").queryKey,
    recreate: nextStepsQuery(result, undefined, "recreate").queryKey,
    animate: motionIdeasQuery(result).queryKey,
  }) satisfies Record<keyof ResultSuggestionMenus, QueryKey>;

export function cacheResultMenus(
  client: QueryClient,
  keys: ReturnType<typeof resultMenuKeys>,
  menus: ResultSuggestionMenus,
  shouldWrite?: (key: QueryKey, suggestions: NextStep[]) => boolean,
) {
  for (const menu of Object.keys(keys) as (keyof ResultSuggestionMenus)[]) {
    const key = keys[menu];
    const suggestions = menus[menu];
    if (!shouldWrite || shouldWrite(key, suggestions)) client.setQueryData(key, { suggestions });
  }
}

export async function keepResultMenus(
  client: QueryClient,
  key: QueryKey,
  menus: ResultSuggestionMenus,
) {
  const [, scope, id, , jobId] = key;
  if (scope !== "result" || typeof id !== "string") return;
  const result = { id, jobId: typeof jobId === "string" ? jobId : undefined };
  await client.cancelQueries({ queryKey: resultSuggestionsKey(id) });
  void client.invalidateQueries({ queryKey: resultSuggestionsKey(id), refetchType: "none" });
  cacheResultMenus(client, resultMenuKeys(result), menus);
}

const changeRequestBody = (request: ChangeRequest) =>
  typeof request === "string" ? { request: request.trim() } : request;

/** The action and prompt for a change to a result, chosen from `actions`. */
export const askChange = (
  result: Result,
  request: ChangeRequest,
  actions: ChangeAction[],
  prompt?: string,
  profileId?: string,
) =>
  post<Suggestions<Change>>("/api/suggestions", {
    surface: "change",
    ...resultIds(result),
    ...changeRequestBody(request),
    actions,
    prompt,
    profileId,
  });

export const inspectImage = (result: Result, upscaled: boolean) =>
  post<ImageInspection>("/api/suggestions/inspect", { ...resultIds(result), upscaled });
