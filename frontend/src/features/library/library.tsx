import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  Cpu,
  FolderKanban,
  HardDrive,
  Layers,
  LayoutTemplate,
  Lightbulb,
  Sparkles,
  type IconNode,
} from "lucide";
import { createMemo, createSignal, For, lazy, Loading, Show, type Component } from "solid-js";

import { leave } from "../../lib/back";
import { persisted } from "../../lib/persisted";
import { useFirstFrame } from "../../lib/reveal";
import { desktop } from "../../lib/viewport";
import { hasPlugin, isAdmin, useDeployment, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Layer, NavItem } from "../../ui/layer";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { SwitchRow } from "../../ui/switch";
import { page } from "../shell/pages";
import { Editor } from "./editor";
import { Files } from "./files";
import { Loras } from "./loras";
import { Models } from "./models";
import { showFiles, useFilesShown } from "./parts";
import { Templates } from "./templates";

type Section = {
  id: string;
  title: string;
  icon: IconNode;
  view: Component;
  group: (typeof GROUPS)[number];
  admin?: boolean;
  /** Studio-agent's files: listed only while Files & Variants is on; its address still opens it. */
  agent?: boolean;
  feature?: string;
  plugin?: string;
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
    id: "projects",
    title: "Projects",
    icon: FolderKanban,
    view: of(
      () => import("../dream/projects"),
      (m) => m.Projects,
    ),
    group: "Yours",
    plugin: "dream",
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
    plugin: "dream",
  },
  {
    id: "taste",
    title: "Taste",
    icon: Sparkles,
    view: lazy(() => import("../taste/taste")),
    group: "Yours",
    plugin: "taste",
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
  const filesShown = useFilesShown();
  const visible = () =>
    SECTIONS.filter(
      (s) =>
        (!s.admin || me.data?.role === "administrator") &&
        (!s.agent || (deployment.data?.agent && (filesShown() || params.section === s.id))) &&
        (!s.feature || me.data?.access.features?.[s.feature] !== false) &&
        (!s.plugin || hasPlugin(me, s.plugin)),
    );
  const current = createMemo(
    () => visible().find((s) => s.id === (params.section ?? last.section)) ?? visible()[0],
  );
  // The section mounts a frame after the layer, in a task of its own.
  const framed = useFirstFrame();
  const [visited, setVisited] = createSignal<string[]>([]);
  const seen = (id: string) => visited().includes(id) || current().id === id;
  const open = (id: string) => {
    setVisited((v) => [...new Set([...v, current().id, id])]);
    saveLast({ section: id });
    navigate(`/library/${id}`, { replace: true });
  };
  const picker = () => (
    <Loading fallback={<span>Library</span>}>
      <Menu
        label="Library Section"
        placement="bottom-start"
        items={[
          ...(isAdmin(me)
            ? [
                {
                  label: "Files & Variants",
                  icon: <Icon of={HardDrive} />,
                  checked: filesShown(),
                  keepOpen: true,
                  onSelect: () => showFiles({ shown: !filesShown() }),
                },
              ]
            : []),
          ...visible().map((s, i, all) => ({
            section: s.group !== all[i - 1]?.group ? s.group : undefined,
            label: s.title,
            icon: <Icon of={s.icon} />,
            checked: s.id === current().id,
            onSelect: () => open(s.id),
          })),
        ]}
        trigger={(p) => (
          <Button {...p} variant="ghost" menu class="-ml-2 px-2 [font:inherit]">
            {current().title}
          </Button>
        )}
      />
    </Loading>
  );
  return (
    <Layer
      label="Library"
      title={desktop() ? "Library" : picker()}
      onClose={() => leave(() => navigate(`/${page()}`, { replace: true }))}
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
                        />
                      )}
                    </For>
                  </div>
                )}
              </For>
              <Show when={isAdmin(me)}>
                <div class="pl-3">
                  <SwitchRow
                    label="Files & Variants"
                    checked={filesShown()}
                    onChange={(shown) => showFiles({ shown })}
                  />
                </div>
              </Show>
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
