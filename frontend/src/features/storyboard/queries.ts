// Storyboards from the Storyboard plugin; the data layer's sync refreshes the open one.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type {
  StoryboardCreateFormInput,
  StoryboardShotInputInput,
  StoryboardStoryboard,
} from "../../api/types.gen";
import { queryOptions } from "../../data/cache/options";
import { queryClient } from "../../queries/client/client";

export const storyboardKeys = {
  all: ["plugin", "storyboard"],
  list: ["plugin", "storyboard", "list"],
  storyboard: (id: number) => ["plugin", "storyboard", "storyboard", id],
} as const;

export const storyboardQueries = {
  list: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/storyboard/storyboards"),
      queryKey: storyboardKeys.list,
    }),
  storyboard: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/storyboard/storyboards/{id}", {
          params: { id: String(id) },
        }),
      queryKey: storyboardKeys.storyboard(id),
    }),
};

const param = (id: number) => ({ id: String(id) });
/** Shows a storyboard as a change's answer has it, ahead of its event. */
const keep = (b: StoryboardStoryboard) =>
  void queryClient.setQueryData(storyboardKeys.storyboard(b.id), b);

export const useStoryboards = () => useQuery(() => storyboardQueries.list());
export const useStoryboard = (id: () => number) =>
  useQuery(() => storyboardQueries.storyboard(id()));

/** Adds a storyboard, or changes the one of `id`; the form shows a refusal. */
export const useSaveStoryboard = () =>
  useMutation(() => ({
    mutationFn: ({ id, input }: { id?: number; input: StoryboardCreateFormInput }) =>
      id
        ? api.request("PATCH /api/plugins/storyboard/storyboards/{id}", {
            params: param(id),
            body: input,
          })
        : api.request("POST /api/plugins/storyboard/storyboards", { body: input }),
    meta: { inlineError: true },
    onSuccess: keep,
  }));
export const useDeleteStoryboard = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/storyboard/storyboards/{id}", { params: param(id) }),
  }));
/** Has the text model write a storyboard's shots, in place of those it has only with `replace`. */
export const useWriteShots = () =>
  useMutation(() => ({
    mutationFn: ({ id, count, replace }: { id: number; count: number; replace: boolean }) =>
      api.request("POST /api/plugins/storyboard/storyboards/{id}/write", {
        params: param(id),
        body: { count, replace },
      }),
    onSuccess: keep,
  }));
/** Adds a shot after the last, or changes the one of `shot`; the form shows a refusal. */
export const useSaveShot = () =>
  useMutation(() => ({
    mutationFn: ({
      id,
      shot,
      input,
    }: {
      id: number;
      shot?: number;
      input: StoryboardShotInputInput;
    }) =>
      shot
        ? api.request("PATCH /api/plugins/storyboard/storyboards/{id}/shots/{shot}", {
            params: { ...param(id), shot: String(shot) },
            body: input,
          })
        : api.request("POST /api/plugins/storyboard/storyboards/{id}/shots", {
            params: param(id),
            body: { shots: [input] },
          }),
    meta: { inlineError: true },
    onSuccess: keep,
  }));
export const useDeleteShot = () =>
  useMutation(() => ({
    mutationFn: ({ id, shot }: { id: number; shot: number }) =>
      api.request("DELETE /api/plugins/storyboard/storyboards/{id}/shots/{shot}", {
        params: { ...param(id), shot: String(shot) },
      }),
    onSuccess: keep,
  }));
/** One after another, as a deck's quick verdicts would find the storyboard just changed. */
const scope = { id: "storyboard" };
/** Makes a new still for each of `shots`, or for every shot lacking one that matches it. */
export const useMakeStills = () =>
  useMutation(() => ({
    scope,
    mutationFn: ({ id, shots }: { id: number; shots?: number[] }) =>
      api.request("POST /api/plugins/storyboard/storyboards/{id}/stills", {
        params: param(id),
        body: { shots },
      }),
    onSuccess: keep,
  }));
/** Makes a new clip for each of `shots`, or for every shot lacking one, then joins them all in order. */
export const useMakeVideo = () =>
  useMutation(() => ({
    scope,
    mutationFn: ({ id, shots }: { id: number; shots?: number[] }) =>
      api.request("POST /api/plugins/storyboard/storyboards/{id}/video", {
        params: param(id),
        body: { shots },
      }),
    onSuccess: keep,
  }));
/** Approves stills as shots' own, or withdraws that. */
export const useApproveStills = () =>
  useMutation(() => ({
    scope,
    mutationFn: ({ id, ...body }: { id: number; stills: number[]; withdraw?: boolean }) =>
      api.request("PUT /api/plugins/storyboard/storyboards/{id}/approval", {
        params: param(id),
        body,
      }),
    onSuccess: keep,
  }));
export const useOrderShots = () =>
  useMutation(() => ({
    mutationFn: ({ id, shots }: { id: number; shots: number[] }) =>
      api.request("PUT /api/plugins/storyboard/storyboards/{id}/order", {
        params: param(id),
        body: { shots },
      }),
    onSuccess: keep,
  }));
