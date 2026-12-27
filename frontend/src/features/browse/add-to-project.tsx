// Add to Dream Project: a Civitai, Reddit or gallery item, or a LoRA or model, as a source of a Dream project.
import { useNavigate } from "@solidjs/router";
import { FolderKanban, Plus } from "lucide";

import { api } from "../../api/client";
import type { DreamSourceInputInput, StoreMedia } from "../../api/types.gen";
import { byName } from "../../lib/sort";
import { useProjects, saveProject } from "../../queries/dream-projects";
import { hasPlugin, useMe } from "../../queries/settings";
import { askText, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";

/**
 * What a pick adds: the sources, read only once a project is picked as they may import or install
 * first; a project with Add & Try by Itself off installs nothing.
 */
export type ToAdd = {
  /** A new project's name and brief to start from. */
  title: string;
  sources: (project: { tryOff?: boolean }) => Promise<DreamSourceInputInput[]>;
};

/** Gallery items to add to a project. */
export const galleryToAdd = (items: StoreMedia[]): ToAdd => ({
  title: items[0]?.title ?? "",
  sources: () =>
    Promise.resolve(
      items.map((m) => ({
        kind: m.kind === "video" ? "video" : "image",
        site: "gallery",
        title: m.title,
        media: [m.id],
      })),
    ),
});

/** Adds what a pick holds to a project, then offers to open it. */
export function useAddSources() {
  const navigate = useNavigate();
  return async (project: { id: number; name: string; tryOff?: boolean }, what: ToAdd) => {
    const id = toast.loading("Adding…");
    try {
      for (const body of await what.sources(project))
        await api.request("POST /api/plugins/dream/projects/{id}/sources", {
          params: { id: String(project.id) },
          body,
        });
      toast.success(`Added to ${project.name}`, {
        id,
        action: {
          label: "Open",
          onClick: () => navigate(`/dream-settings/projects?project=${project.id}`),
        },
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't add to the project", { id });
    }
  };
}

/** Add to Dream Project's row: the projects, A–Z, then New Project…; none while Dream is off. */
export function useAddToProject() {
  const me = useMe();
  const projects = useProjects(() => hasPlugin(me, "dream"));
  const add = useAddSources();
  const create = (what: ToAdd) =>
    askText({
      title: "New Project",
      label: "Name",
      action: "Create",
      initial: what.title.slice(0, 100),
      refuse: taken(projects.data),
      run: (name) =>
        void saveProject({
          input: {
            name,
            enabled: true,
            brief: { description: what.title || name },
            constraints: {},
          },
        }).then(
          (p) => add(p, what),
          (e: unknown) =>
            toast.error(e instanceof Error ? e.message : "Couldn't create the project"),
        ),
    });
  return (what: ToAdd): MenuItem[] =>
    hasPlugin(me, "dream")
      ? [
          {
            label: "Add to Dream Project",
            icon: <Icon of={FolderKanban} />,
            items: [
              ...(projects.data ?? []).toSorted(byName).map((p) => ({
                label: p.name,
                onSelect: () => void add(p, what),
              })),
              {
                label: "New Project…",
                icon: <Icon of={Plus} />,
                divider: !!projects.data?.length,
                onSelect: () => create(what),
              },
            ],
          },
        ]
      : [];
}
