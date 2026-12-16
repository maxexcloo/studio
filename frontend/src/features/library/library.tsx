import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  BookOpen,
  ChevronDown,
  Cpu,
  FileText,
  FolderKanban,
  HardDrive,
  Layers,
  LayoutTemplate,
  Lightbulb,
  Sparkles,
  Users,
  type IconNode,
} from "lucide";
import { createMemo, createSignal, For, lazy, Loading, Show, type Component } from "solid-js";

import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import { hasPlugin, useDeployment, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Layer, NavItem } from "../../ui/layer";
import { Menu } from "../../ui/menu";
import { Page } from "../../ui/page";
import { People } from "../people/people";
import { page } from "../shell/pages";
import { Editor } from "./editor";
import { Files } from "./files";
import { Guides } from "./guides";
import { Loras } from "./loras";
import { UseConfirm } from "./menu";
import { Models } from "./models";
import { BarSlot, SectionTitle } from "./parts";
import { Prompts } from "./prompts";
import { Templates } from "./templates";

type Section = {
  id: string;
  title: string;
  icon: IconNode;
  view: Component;
  group: (typeof GROUPS)[number];
  admin?: boolean;
  agent?: boolean;
  feature?: string;
  plugin?: string;
  /** Without a toolbar of its own, so desktop gives it a heading. */
  plain?: boolean;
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
  { id: "guides", title: "Guides", icon: BookOpen, view: Guides, group: "Prompting" },
  { id: "prompts", title: "Prompts", icon: FileText, view: Prompts, group: "Prompting" },
  {
    id: "templates",
    title: "Templates",
    icon: LayoutTemplate,
    view: Templates,
    group: "Prompting",
  },
  {
    id: "people",
    title: "People",
    icon: Users,
    view: People,
    group: "Yours",
    feature: "characters",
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
    plain: true,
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
    plain: true,
  },
  {
    id: "taste",
    title: "Taste",
    icon: Sparkles,
    view: lazy(() => import("../taste/taste")),
    group: "Yours",
    plugin: "taste",
    plain: true,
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
        (!s.plugin || hasPlugin(me, s.plugin)),
    );
  const current = createMemo(
    () => visible().find((s) => s.id === (params.section ?? last.section)) ?? visible()[0],
  );
  const [bar, setBar] = createSignal<HTMLElement>();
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
        items={visible().map((s, i, all) => ({
          section: s.group !== all[i - 1]?.group ? s.group : undefined,
          label: s.title,
          icon: <Icon of={s.icon} />,
          checked: s.id === current().id,
          onSelect: () => open(s.id),
        }))}
        trigger={(p) => (
          <button
            {...p}
            class="flex min-h-11 items-center gap-1.5 rounded-md text-base font-medium"
          >
            {current().title}
            <Icon of={ChevronDown} class="text-muted" />
          </button>
        )}
      />
    </Loading>
  );
  return (
    <Layer
      label="Library"
      title={desktop() ? "Library" : picker()}
      onClose={() => navigate(`/${page()}`)}
      bar={setBar}
      scroller={() => bodies.get(current().id)}
    >
      <Guard what="the library" class="flex-1 justify-center">
        <Loading
          fallback={
            <div class="flex-1">
              <LoadingState label="Loading Library" />
            </div>
          }
        >
          <Show when={desktop()}>
            <nav aria-label="Library Sections" class="w-60 shrink-0 overflow-y-auto px-3">
              <For each={GROUPS.filter((g) => visible().some((s) => s.group === g))}>
                {(group) => (
                  <div class="space-y-0.5 pb-4">
                    <h3 class="px-3 pb-1 text-xs text-muted">{group}</h3>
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
            </nav>
          </Show>
          <For each={visible()}>
            {(s) => (
              <Show when={seen(s.id)}>
                <div
                  ref={(el) => bodies.set(s.id, el)}
                  class={[
                    "min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain pb-(--safe-bottom)",
                    current().id === s.id ? "flex" : "hidden",
                  ]}
                >
                  <BarSlot value={() => (current().id === s.id ? bar() : undefined)}>
                    <SectionTitle value={s.title}>
                      <Page class="flex flex-1 flex-col">
                        <Show when={s.plain && desktop()}>
                          <h2 class="flex min-h-16 items-center pl-4 text-lg font-medium">
                            {s.title}
                          </h2>
                        </Show>
                        <Guard what={s.title}>
                          <Loading fallback={<LoadingState label={`Loading ${s.title}`} />}>
                            <Dynamic component={s.view} />
                          </Loading>
                        </Guard>
                      </Page>
                    </SectionTitle>
                  </BarSlot>
                </div>
              </Show>
            )}
          </For>
          <Editor />
          <UseConfirm />
        </Loading>
      </Guard>
    </Layer>
  );
}
