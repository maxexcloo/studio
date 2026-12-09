import { useLocation, useNavigate } from "@solidjs/router";
import { Ellipsis, Info, Pencil, Plus, Trash2 } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";
import type { DreamProject } from "studio-web/types";

import { thumbUrl } from "../../api/media";
import {
  useDeleteProject,
  useProjectResults,
  useProjects,
  useSaveProject,
} from "../../queries/dream-projects";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { SwitchRow } from "../../ui/switch";
import { limitBadges } from "./limits";
import { ProjectForm } from "./project-form";
import { ProjectSheet } from "./project-sheet";
import { since } from "./state";

/** Projects A–Z: what Dream works on, how each is going and its share of turns. */
export function Projects() {
  const projects = useProjects();
  const [editing, setEditing] = createSignal<DreamProject | "new">();
  const location = useLocation();
  const open = () => Number(location.pathname.split("/")[3]) || undefined;
  return (
    <div class="mx-auto max-w-5xl space-y-3 px-3 pb-8 md:px-6">
      <div class="flex items-center gap-2 py-1">
        <p class="flex-1 text-sm text-muted">Dream takes turns between your enabled projects.</p>
        <Button size="sm" onClick={() => setEditing("new")}>
          <Icon of={Plus} />
          New Project
        </Button>
      </div>
      <div class="grid gap-3 md:grid-cols-2">
        <For
          each={projects.data}
          fallback={<Empty>No projects yet. A project tells Dream what to explore.</Empty>}
        >
          {(p) => <ProjectCard project={p} onEdit={() => setEditing(p)} />}
        </For>
      </div>
      <ProjectSheet id={open()} onEdit={setEditing} />
      <ProjectForm project={editing()} onClose={() => setEditing(undefined)} />
    </div>
  );
}

function ProjectCard(props: { project: DreamProject; onEdit: () => void }) {
  const save = useSaveProject();
  const remove = useDeleteProject();
  const navigate = useNavigate();
  const [confirming, setConfirming] = createSignal(false);
  const p = () => props.project;
  const open = () => navigate(`/dream/projects/${p().id}`);
  const models = useModels();
  const toggle = (enabled: boolean) =>
    save.mutate({ id: p().id, input: { ...p(), enabled, constraints: p().constraints } });
  return (
    <article
      class={[
        "space-y-3 rounded-lg border border-border bg-surface p-4",
        { "opacity-70": !p().enabled },
      ]}
    >
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1">
          <h3 class="truncate text-base font-medium">
            <button
              type="button"
              class="max-w-full truncate rounded-sm text-left focus-visible:status-focused"
              onClick={open}
            >
              {p().name}
            </button>
          </h3>
          <div class="mt-1 flex flex-wrap gap-1.5 text-xs">
            <Show when={!p().enabled}>
              <span class="rounded-full bg-default px-2 py-0.5 text-muted">Disabled</span>
            </Show>
            <Show when={p().favoured}>
              <span class="rounded-full bg-default px-2 py-0.5">Higher Priority</span>
            </Show>
            <Loading fallback={null}>
              <NewCount id={p().id} />
            </Loading>
            <For
              each={limitBadges(
                p().constraints,
                (id) => models.data?.find((m) => m.id === id)?.name ?? id,
              )}
            >
              {(c) => (
                <span class="rounded-full border border-border px-2 py-0.5 text-muted">{c}</span>
              )}
            </For>
          </div>
        </div>
        <Menu
          trigger={(t) => (
            <Button {...t} variant="ghost" label={`${p().name} Menu`}>
              <Icon of={Ellipsis} />
            </Button>
          )}
          items={[
            { label: "Open", icon: <Icon of={Info} />, onSelect: open },
            { label: "Edit…", icon: <Icon of={Pencil} />, onSelect: props.onEdit },
            {
              label: "Delete…",
              icon: <Icon of={Trash2} />,
              danger: true,
              onSelect: () => setConfirming(true),
            },
          ]}
        />
      </div>
      <p class="line-clamp-2 text-sm text-muted">{p().brief.description}</p>
      <Loading
        fallback={
          <div class="grid h-12 grid-cols-8 gap-1">
            <For each={Array(8)}>{() => <div class="rounded-sm bg-default" />}</For>
          </div>
        }
      >
        <Thumbs id={p().id} />
      </Loading>
      <p class="text-xs text-muted tabular-nums">
        Kept {p().stats.kept} · Liked {p().stats.liked}
        {p().stats.review === null ? "" : ` · Brief Score ${p().stats.review!.toFixed(2)}`} ·{" "}
        {Math.round(p().stats.share * 100)}% of turns
      </p>
      <SwitchRow label="Enabled" checked={p().enabled} onChange={toggle} />
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title={`Delete ${p().name}`}
        action="Delete"
        danger
        onConfirm={() => remove.mutate(p().id)}
      >
        Its cards stay in your gallery; Dream stops working on it.
      </Confirm>
    </article>
  );
}

function Thumbs(props: { id: number }) {
  const results = useProjectResults(() => props.id);
  const ids = () =>
    results.data.flatMap((c) => (c.choices ?? []).map((ch) => ch.mediaId)).slice(0, 8);
  return (
    <div class="grid grid-cols-8 gap-1">
      <For each={ids()} fallback={<p class="col-span-8 text-xs text-muted">No results yet.</p>}>
        {(id) => (
          <img
            src={thumbUrl({ id })}
            alt=""
            loading="lazy"
            class="aspect-square w-full rounded-sm bg-default object-cover"
          />
        )}
      </For>
    </div>
  );
}

function NewCount(props: { id: number }) {
  const results = useProjectResults(() => props.id);
  const fresh = () =>
    results.data.filter((c) => c.status === "ready" && c.createdAt > (since() ?? 0)).length;
  return (
    <Show when={fresh()}>
      <span class="rounded-full bg-accent px-2 py-0.5 text-accent-foreground">{fresh()} New</span>
    </Show>
  );
}
