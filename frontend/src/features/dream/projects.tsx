import { useNavigate, useSearchParams } from "@solidjs/router";
import { Ellipsis, Info, Pencil, Plus, Trash2 } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamProject } from "../../api/types.gen";
import { useDeleteProject, useProjects, useSaveProject } from "../../queries/dream-projects";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { SwitchRow } from "../../ui/switch";
import { Toolbar } from "../library/parts";
import { limitBadges } from "./limits";
import { ProjectForm } from "./project-form";
import { ProjectSheet } from "./project-sheet";

/** Projects A–Z: what Dream works on, how each is going and its share of turns. */
export function Projects() {
  const projects = useProjects();
  const [editing, setEditing] = createSignal<DreamProject | "new">();
  const [search] = useSearchParams<{ project?: string }>();
  const open = () => Number(search.project) || undefined;
  const [q, setQ] = createSignal("");
  const shown = createMemo(() =>
    projects.data.filter((p) =>
      `${p.name} ${p.brief.description}`.toLowerCase().includes(q().trim().toLowerCase()),
    ),
  );
  return (
    <div class="flex w-full flex-1 flex-col space-y-3 pb-8">
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Projects"
        action={
          <Button variant="secondary" onClick={() => setEditing("new")}>
            <Icon of={Plus} />
            New Project
          </Button>
        }
      />
      <Show when={projects.data.length}>
        <p class="text-sm text-muted">Dream takes turns between your enabled projects.</p>
      </Show>
      <Show
        when={shown().length}
        fallback={
          projects.data.length ? (
            <Empty>No projects match.</Empty>
          ) : (
            <Empty title="No Projects Yet">A project tells Dream what to explore.</Empty>
          )
        }
      >
        <div class="grid gap-3 md:grid-cols-2">
          <For each={shown()} keyed={(p) => p.id}>
            {(p) => <ProjectCard project={p()} onEdit={() => setEditing(p())} />}
          </For>
        </div>
      </Show>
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
  const open = () => navigate(`/library/projects?project=${p().id}`);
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
              class="max-w-full truncate rounded-sm text-left focus-visible:status-focused pointer-coarse:min-h-11"
              onClick={open}
            >
              {p().name}
            </button>
          </h3>
          <div class="mt-1 flex flex-wrap gap-1.5">
            <Show when={!p().enabled}>
              <Chip size="sm">Disabled</Chip>
            </Show>
            <Show when={p().favoured}>
              <Chip size="sm">Higher Priority</Chip>
            </Show>
            <Show when={p().unseen}>
              <Chip size="sm" tone="accent">
                {p().unseen} New
              </Chip>
            </Show>
            <For
              each={limitBadges(
                p().constraints,
                (id) => models.data?.find((m) => m.id === id)?.name ?? id,
              )}
            >
              {(c) => <Chip size="sm">{c}</Chip>}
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
            { label: "Edit", icon: <Icon of={Pencil} />, onSelect: props.onEdit },
            { label: "Open", icon: <Icon of={Info} />, onSelect: open },
            {
              label: "Delete",
              icon: <Icon of={Trash2} />,
              danger: true,
              divider: true,
              onSelect: () => setConfirming(true),
            },
          ]}
        />
      </div>
      <p class="line-clamp-2 text-sm text-muted">{p().brief.description}</p>
      <Thumbs ids={p().coverIds ?? []} />
      <p class="text-xs text-muted tabular-nums">
        Kept {p().stats.kept} · Liked {p().stats.liked}
        {p().stats.review === null
          ? ""
          : ` · Brief Score ${p().stats.review!.toFixed(1)}/10`} ·{" "}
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
        Dream stops making cards for it. Existing ones stay in your gallery.
      </Confirm>
    </article>
  );
}

function Thumbs(props: { ids: number[] }) {
  return (
    <div class="grid grid-cols-8 gap-1">
      <For each={props.ids} fallback={<Empty class="col-span-8">No results yet.</Empty>}>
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
