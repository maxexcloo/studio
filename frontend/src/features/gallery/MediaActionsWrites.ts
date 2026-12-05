// What an item's actions read and write: Library styles (Animate themes and modifiers, change
// templates) and the routes behind its runs, frames, video edits, reports and Title & Notes. Queued
// jobs and changed media reach every view through account events.
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "studio-web";
import type { LibraryStyle, StoreMedia, StudioRequest } from "studio-web/types";

export type Style = LibraryStyle;

/** Built-in and Library styles of one kind; the Library plugin serves them. */
export function useStyles(kind: "animate" | "change", enabled: boolean) {
  return (
    useQuery({
      enabled,
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/styles/{kind}", {
          params: { kind },
          signal,
        }),
      queryKey: ["plugin", "library", "styles", kind],
      select: (answer) => answer.items ?? [],
    }).data ?? []
  );
}

/** Whether a change template may run for an action; templates without actions allow both. */
export const allows = (style: Style, action: "edit" | "recreate") =>
  !style.actions?.length || style.actions.includes(action);

type Recreate = StudioRequest<"POST /api/media/recreate">;
type Animate = StudioRequest<"POST /api/plugins/chat/animate">;
type Edit = StudioRequest<"POST /api/plugins/chat/edit">;
type More = StudioRequest<"POST /api/plugins/chat/more">;

const params = (item: Pick<StoreMedia, "id">) => ({
  params: { id: String(item.id) },
});

/** Every write an item's actions make. */
export function useItemWrites() {
  return {
    animate: useMutation({
      mutationFn: (body: Animate) => api.request("POST /api/plugins/chat/animate", { body }),
    }),
    /** Title & Notes. */
    describe: useMutation({
      mutationFn: ({ item, notes, title }: { item: StoreMedia; notes: string; title: string }) =>
        api.request("PATCH /api/media/{id}", {
          body: { notes, title },
          ...params(item),
        }),
    }),
    edit: useMutation({
      mutationFn: (body: Edit) => api.request("POST /api/plugins/chat/edit", { body }),
    }),
    /** Saves the frame at `at` seconds as a new image. */
    keepFrame: useMutation({
      mutationFn: ({ at, item }: { at: number; item: StoreMedia }) =>
        api.request("POST /api/media/{id}/frames", {
          body: { at },
          ...params(item),
        }),
    }),
    more: useMutation({
      mutationFn: (body: More) => api.request("POST /api/plugins/chat/more", { body }),
    }),
    motionPrompt: useMutation({
      mutationFn: (body: Animate) =>
        api.request("POST /api/plugins/chat/animate/prompts", { body }),
    }),
    purge: useMutation({
      mutationFn: (item: StoreMedia) => api.request("DELETE /api/media/{id}/purge", params(item)),
    }),
    recreate: useMutation({
      mutationFn: (body: Recreate) => api.request("POST /api/media/recreate", { body }),
    }),
    /** Makes the item, or a video's frame at `at` seconds, a composer reference. */
    reference: useMutation({
      mutationFn: ({ at, item }: { at?: number; item: StoreMedia }) =>
        api.request("POST /api/reference-assets/from-gallery", {
          body: { mediaId: item.id, ...(at !== undefined && { at }) },
        }),
    }),
    /** Dislikes the item and records what is wrong with it; a fix runs separately. */
    report: useMutation({
      mutationFn: ({ issue, item }: { issue: string; item: StoreMedia }) =>
        api.request("POST /api/media/{id}/report", {
          body: { issue },
          ...params(item),
        }),
    }),
    /** Asks the prompt assistant to rewrite a prompt so the reported issue goes away. */
    fix: useMutation({
      mutationFn: (body: { issue: string; model: string; prompt: string }) =>
        api.request("POST /api/plugins/chat/assistant", {
          body: { action: "fix", ...body },
        }),
    }),
    videoEdit: useMutation({
      mutationFn: ({ edit, item }: { edit: string; item: StoreMedia }) =>
        api.request("POST /api/media/{id}/video-edit", {
          body: { edit },
          ...params(item),
        }),
    }),
  };
}

export type ItemWrites = ReturnType<typeof useItemWrites>;
