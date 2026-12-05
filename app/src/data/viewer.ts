// What the viewer's menus read and write: Library styles (Animate themes and modifiers, change
// templates) and the routes behind Animate, Discover, Report, Title & Notes, frames and video edits.
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "studio-web";
import type { LibraryStyle, StudioRequest } from "studio-web/types";

import type { MediaItem } from "./media";

export type StyleKind = "animate" | "change";
export type Style = LibraryStyle;

/** Built-in and Library styles of one kind; the Library plugin serves them. */
export function useStyles(kind: StyleKind, enabled: boolean) {
  return (
    useQuery({
      enabled,
      queryFn: ({ signal }) =>
        api.request("GET /api/plugins/library/styles/{kind}", { params: { kind }, signal }),
      queryKey: ["plugin", "library", "styles", kind],
      select: (answer) => answer.items ?? [],
    }).data ?? []
  );
}

/** Whether a change template may run for an action; templates without actions allow both. */
export const allows = (style: Style, action: "edit" | "recreate") =>
  !style.actions?.length || style.actions.includes(action);

type Animate = StudioRequest<"POST /api/plugins/chat/animate">;
type Recreate = StudioRequest<"POST /api/media/recreate">;
type Assistant = StudioRequest<"POST /api/plugins/chat/assistant">;

const idOf = (item: Pick<MediaItem, "id">) => ({ id: String(item.id) });

/** Every write the viewer's menus make; queued jobs and changed media arrive through events. */
export function useViewerWrites() {
  const recreate = useMutation({
    mutationFn: (body: Recreate) => api.request("POST /api/media/recreate", { body }),
  });
  const animate = useMutation({
    mutationFn: (body: Animate) => api.request("POST /api/plugins/chat/animate", { body }),
  });
  const motionPrompt = useMutation({
    mutationFn: (body: Animate) => api.request("POST /api/plugins/chat/animate/prompts", { body }),
  });
  const assistant = useMutation({
    mutationFn: (body: Assistant) => api.request("POST /api/plugins/chat/assistant", { body }),
  });
  const more = useMutation({
    mutationFn: (body: StudioRequest<"POST /api/plugins/chat/more">) =>
      api.request("POST /api/plugins/chat/more", { body }),
  });
  const report = useMutation({
    mutationFn: ({ issue, item }: { issue: string; item: MediaItem }) =>
      api.request("POST /api/media/{id}/report", { body: { issue }, params: idOf(item) }),
  });
  const describe = useMutation({
    mutationFn: ({ item, notes, title }: { item: MediaItem; notes: string; title: string }) =>
      api.request("PATCH /api/media/{id}", { body: { notes, title }, params: idOf(item) }),
  });
  const keepFrame = useMutation({
    mutationFn: ({ at, item }: { at: number; item: MediaItem }) =>
      api.request("POST /api/media/{id}/frames", { body: { at }, params: idOf(item) }),
  });
  const videoEdit = useMutation({
    mutationFn: ({ edit, item }: { edit: string; item: MediaItem }) =>
      api.request("POST /api/media/{id}/video-edit", { body: { edit }, params: idOf(item) }),
  });
  const savePerson = useMutation({
    mutationFn: ({ item, name }: { item: MediaItem; name: string }) => {
      const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
      return api.request("PUT /api/plugins/library/items/{kind}/{id...}", {
        body: {
          data: { referenceIds: [item.id] },
          description: "",
          id,
          kind: "people",
          name,
          uncensored: false,
          version: 0,
        },
        params: { id, kind: "people" },
      });
    },
  });
  return {
    animate,
    assistant,
    describe,
    keepFrame,
    more,
    motionPrompt,
    recreate,
    report,
    savePerson,
    videoEdit,
  };
}
