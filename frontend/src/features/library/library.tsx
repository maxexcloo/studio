import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  Cpu,
  ArchiveRestore,
  FolderKanban,
  HardDrive,
  Layers,
  LayoutTemplate,
  Lightbulb,
  Sparkles,
  type IconNode,
} from "lucide";
import { createMemo, For, lazy, Loading, Show, type Component } from "solid-js";

import { leave } from "../../lib/back";
import { persisted } from "../../lib/persisted";
import { useFirstFrame, useVisited } from "../../lib/reveal";
import { desktop } from "../../lib/viewport";
import { hasPlugin, useDeployment, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Layer, NavItem, SectionMenu } from "../../ui/layer";
import { Page } from "../../ui/page";
import { beneath } from "../shell/pages";
import { Editor } from "./editor";
import { Files } from "./files";
import { Loras } from "./loras";
import { Models } from "./models";
import { Templates } from "./templates";

type Section = {
  id: string;
  title: string;
  icon: IconNode;
  view: Component;
  group: (typeof GROUPS)[number];
  admin?: boolean;
  /** Studio-agent's files, listed only where the deployment runs it. */
  agent?: boolean;
  feature?: string;
  /** Shown while any of these plugins is on. */
  plugins?: string[];
};
const of = <M,>(load: () => Promise<M>, pick: (m: M) => Component) =>
  lazy(() => load().then((m) => ({ default: pick(m) })));
const GROUPS = ["Model Setup", "Prompting", "Yours"] as const;
const SECTIONS: Section[] = [
  {
    id: "files",
    title: "Files",
    icon: HardDrive,
    view: Files,
    group: "Model Setup",
    admin: true,
    agent: true,
  },
  {
    id: "loras",
    title: "LoRAs",
    icon: Layers,
    view: Loras,
    group: "Model Setup",
    feature: "loras",
  },
  { id: "models", title: "Models", icon: Cpu, view: Models, group: "Model Setup", admin: true },
  {
    id: "templates",
    title: "Templates",
    icon: LayoutTemplate,
    view: Templates,
    group: "Prompting",
  },
  {
    id: "discards",
    title: "Discards",
    icon: ArchiveRestore,
    view: of(
      () => import("../dream/discards"),
      (m) => m.Discards,
    ),
    group: "Yours",
    plugins: ["dream"],
  },
  {
    id: "projects",
    title: "Projects",
    icon: FolderKanban,
    view: of(
      () => import("../dream/projects"),
      (m) => m.Projects,
    ),
    group: "Yours",
    plugins: ["dream"],
  },
  {
    id: "suggestions",
    title: "Suggestions",
    icon: Lightbulb,
    view: of(
      () => import("../dream/suggestions"),
      (m) => m.Suggestions,
    ),
    group: "Yours",
    plugins: ["dream"],
  },
  {
    id: "taste",
    title: "Taste",
    icon: Sparkles,
    view: lazy(() => import("../taste/taste")),
    group: "Yours",
    plugins: ["taste"],
  },
];
const [last, saveLast] = persisted("library", { section: "models" });

/** Library: a large modal on desktop and a full-screen layer on phones; sections mount on first visit and keep their scroll. */
export default function Library() {
  const bodies = new Map<string, HTMLElement>();
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const deployment = useDeployment();
  const visible = () =>
    SECTIONS.filter(
      (s) =>
        (!s.admin || me.data?.role === "administrator") &&
        (!s.agent || deployment.data?.agent) &&
        (!s.feature || me.data?.access.features?.[s.feature] !== false) &&
        (!s.plugins || s.plugins.some((id) => hasPlugin(me, id))),
    );
  const current = createMemo(
    () => visible().find((s) => s.id === (params.section ?? last.section)) ?? visible()[0],
  );
  // The section mounts a frame after the layer, in a task of its own.
  const framed = useFirstFrame();
  const { seen, visit } = useVisited(() => current().id);
  const open = (id: string) => {
    visit(id);
    saveLast({ section: id });
    navigate(`/library/${id}`, { replace: true });
  };
  return (
    <Layer
      label="Library"
      title={
        desktop() ? (
          "Library"
        ) : (
          <SectionMenu name="Library" sections={visible()} current={current().id} onSelect={open} />
        )
      }
      onClose={() => leave(() => navigate(beneath(), { replace: true }))}
      scroller={() => bodies.get(current().id)}
      place={() => current().id}
    >
      <Guard what="the library">
        <Loading
          fallback={
            <div class="flex flex-1">
              <LoadingState label="Loading Library" />
            </div>
          }
        >
          <Show when={desktop()}>
            <nav aria-label="Library Sections" class="pane w-60 shrink-0 px-3 pb-3">
              <For each={GROUPS.filter((g) => visible().some((s) => s.group === g))}>
                {(group) => (
                  <div class="space-y-0.5 pb-4">
                    <h3 class="px-3 pb-1 text-xs font-medium text-muted">{group}</h3>
                    <For each={visible().filter((s) => s.group === group)}>
                      {(s) => (
                        <NavItem
                          label={s.title}
                          icon={<Icon of={s.icon} />}
                          current={current().id === s.id}
                          onClick={() => open(s.id)}
                          href={`/library/${s.id}`}
                        />
                      )}
                    </For>
                  </div>
                )}
              </For>
            </nav>
          </Show>
          <For each={visible()}>
            {(s) => (
              <Show when={framed() && seen(s.id)}>
                <div
                  ref={(el) => bodies.set(s.id, el)}
                  class={[
                    "min-h-0 flex-1 flex-col pane pb-(--safe-bottom)",
                    current().id === s.id ? "flex" : "hidden",
                  ]}
                >
                  {/* Plays again each time its section shows. */}
                  <Page class="flex flex-1 animate-view-enter flex-col">
                    <Guard what={s.title}>
                      <Loading fallback={<LoadingState label={`Loading ${s.title}`} />}>
                        <Dynamic component={s.view} />
                      </Loading>
                    </Guard>
                  </Page>
                </div>
              </Show>
            )}
          </For>
          <Editor />
        </Loading>
      </Guard>
    </Layer>
  );
}
