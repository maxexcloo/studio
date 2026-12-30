// Add to Dream Project: a Civitai, Reddit or gallery item, or a LoRA or model, as a source of a Dream project.
import { useNavigate } from "@solidjs/router";
import { FolderKanban, Plus } from "lucide";

import { api } from "../../../api/client";
import type { DreamSourceInputInput, StoreMedia } from "../../../api/types.gen";
import { openNewProject, plainDraft, type Written } from "../../../app/openers/new-project";
import { byName } from "../../../lib/lists/sort";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { briefFrom, useProjects, useWrites } from "../../../queries/plugins/projects";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { toast } from "../../../ui/notices/toast";

/**
 * What a pick adds: the sources, read only once a project is picked as they may import or install
 * first; a project with Add & Try by Itself off installs nothing.
 */
export type ToAdd = {
  /** A new project's name and brief where Studio can't write them. */
  title: string;
  /** What a new project's brief is written from: the pictures' prompts, or titles. */
  prompts: string[];
  /** Gallery images, whose shared look writes the brief once there are enough. */
  images?: number[];
  sources: (project: { tryOff?: boolean }) => Promise<DreamSourceInputInput[]>;
  /** The gallery items it stands for, where only a pick reads them, as a whole collection's. */
  read?: () => Promise<StoreMedia[]>;
};

/** Gallery items to add to a project. */
export const galleryToAdd = (items: StoreMedia[]): ToAdd => ({
  title: items[0]?.title ?? "",
  prompts: items.map((m) => m.prompt || m.title),
  images: items.filter((m) => m.kind === "image").map((m) => m.id),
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

/** A list of gallery items to add to a project, read once one is picked; `title` names a new project. */
export const listToAdd = (title: string, read: () => Promise<StoreMedia[]>): ToAdd => ({
  title,
  prompts: [],
  sources: async (project) => galleryToAdd(await read()).sources(project),
  read,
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

/** A new project's brief from what it starts with: a moodboard's reading of enough images, else their prompts. */
async function briefOf({ images = [], prompts }: ToAdd): Promise<Written> {
  if (images.length >= BOARD.min) {
    const found = await api.request("POST /api/assistant/moodboard", {
      body: { ids: images.slice(0, BOARD.max) },
    });
    return {
      name: found.name,
      description: found.brief,
      styles: found.look,
      loras: found.loras?.map((l) => l.name),
    };
  }
  const list = prompts.filter(Boolean).slice(0, BOARD.max);
  return {
    description: await briefFrom(
      `More pictures like these:\n${list.map((p) => `- ${p.slice(0, 1000)}`).join("\n")}`,
    ),
  };
}

/** Add to Dream Project's row: the projects, A–Z, then New Project…; none while Dream is off. */
export function useAddToProject() {
  const me = useMe();
  const projects = useProjects(() => hasPlugin(me, "dream"));
  const add = useAddSources();
  const writes = useWrites();
  const create = (what: ToAdd) =>
    openNewProject({
      draft: writes() ? plainDraft() : plainDraft(what.title.slice(0, 100), what.title),
      write: writes()
        ? async () => briefOf(what.read ? galleryToAdd(await what.read()) : what)
        : undefined,
      onCreated: (p) => void add(p, what),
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

/** How many images a moodboard takes, as the server allows. */
export const BOARD = { min: 3, max: 10 };
