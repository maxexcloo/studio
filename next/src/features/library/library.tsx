import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import {
  BookOpen,
  ChevronDown,
  Cpu,
  FileText,
  HardDrive,
  Layers,
  Users,
  type IconNode,
} from "lucide";
import { createMemo, createSignal, For, Loading, Show, type Component } from "solid-js";

import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import { useDeployment, useMe } from "../../queries/settings";
import { Loading as Waiting } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { People } from "../people/people";
import { Layer, NavItem } from "../settings/layer";
import { page } from "../shell/pages";
import { Editor } from "./editor";
import { Files } from "./files";
import { Guides } from "./guides";
import { Loras } from "./loras";
import { Models } from "./models";
import { Prompts } from "./prompts";

type Section = {
  id: string;
  title: string;
  icon: IconNode;
  view: Component;
  admin?: boolean;
  agent?: boolean;
};
const SECTIONS: Section[] = [
  { id: "prompts", title: "Prompts & Templates", icon: FileText, view: Prompts },
  { id: "loras", title: "LoRAs", icon: Layers, view: Loras },
  { id: "people", title: "People", icon: Users, view: People },
  { id: "guides", title: "Guides", icon: BookOpen, view: Guides },
  { id: "models", title: "Models", icon: Cpu, view: Models, admin: true },
  { id: "files", title: "Files", icon: HardDrive, view: Files, admin: true, agent: true },
];
const [last, saveLast] = persisted("library", { section: "prompts" });

/** Library: a large modal on desktop and a full-screen layer on phones; sections mount on first visit and keep their scroll. */
export default function Library() {
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const deployment = useDeployment();
  const visible = () =>
    SECTIONS.filter(
      (s) =>
        (!s.admin || me.data?.role === "administrator") && (!s.agent || deployment.data?.agent),
    );
  const current = createMemo(
    () => visible().find((s) => s.id === (params.section ?? last.section)) ?? visible()[0],
  );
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
        label="Library section"
        placement="bottom-start"
        items={visible().map((s) => ({
          label: s.title,
          icon: <Icon of={s.icon} />,
          disabled: s.id === current().id,
          onSelect: () => open(s.id),
        }))}
        trigger={(p) => (
          <button
            {...p}
            class="flex min-h-11 items-center gap-1.5 rounded-md text-base font-medium"
          >
            {current().title}
            <Icon of={ChevronDown} class="size-4 text-muted" />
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
    >
      <Guard what="the library" class="flex-1 justify-center">
        <Loading
          fallback={
            <div class="flex-1">
              <Waiting label="Loading Library" />
            </div>
          }
        >
          <Show when={desktop()}>
            <nav
              aria-label="Library sections"
              class="w-56 shrink-0 space-y-0.5 overflow-y-auto px-3"
            >
              <For each={visible()}>
                {(s) => (
                  <NavItem
                    label={s.title}
                    icon={<Icon of={s.icon} />}
                    current={current().id === s.id}
                    onClick={() => open(s.id)}
                  />
                )}
              </For>
            </nav>
          </Show>
          <For each={visible()}>
            {(s) => (
              <Show when={seen(s.id)}>
                <div
                  class={[
                    "min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 pb-[max(2rem,env(safe-area-inset-bottom))] md:px-8",
                    { hidden: current().id !== s.id },
                  ]}
                >
                  <div class="mx-auto max-w-3xl">
                    <Guard what={s.title}>
                      <Dynamic component={s.view} />
                    </Guard>
                  </div>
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
