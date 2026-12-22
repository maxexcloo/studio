import { useNavigate, useSearchParams } from "@solidjs/router";
import { Ellipsis, ExternalLink, Lightbulb, Pencil, Plus, Trash2 } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamProject } from "../../api/types.gen";
import {
  useDeleteProject,
  useProjects,
  useProposals,
  useSaveProject,
} from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { CountBadge } from "../../ui/count-badge";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { SwitchRow } from "../../ui/switch";
import { Toolbar } from "../../ui/toolbar";
import { limitBadges } from "./limits";
import { ProjectForm } from "./project-form";
import { useLimitNames } from "./project-limits";
import { ProjectSheet } from "./project-sheet";

/** Projects A–Z: what Dream works on, how each is going and its share of turns. */
export function Projects() {
  const projects = useProjects();
  const proposals = useProposals();
  const navigate = useNavigate();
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
        tools={
          <Show when={(proposals.data ?? []).length}>
            {(n) => (
              <Button
                variant="ghost"
                label="Suggestions"
                class="relative"
                onClick={() => navigate("/library/suggestions")}
              >
                <Icon of={Lightbulb} />
                <CountBadge count={n()} />
              </Button>
            )}
          </Show>
        }
        primary={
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
  const names = useLimitNames();
  const set = (patch: Partial<DreamProject>) =>
    save.mutate({ id: p().id, input: { ...p(), ...patch, constraints: p().constraints } });
  return (
    <article
      class={["space-y-3 rounded-lg bg-(--card-surface) p-4", { "opacity-70": !p().enabled }]}
    >
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1">
          <h3 class="truncate text-base font-medium">
            <a
              href={`/library/projects?project=${p().id}`}
              class="inline-block max-w-full truncate rounded-sm align-top focus-visible:status-focused pointer-coarse:leading-11"
            >
              {p().name}
            </a>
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
            <For each={limitBadges(p().constraints, names)}>
              {(c) => <Chip size="sm">{c}</Chip>}
            </For>
          </div>
        </div>
        <Menu
          label={`${p().name} Actions`}
          trigger={(t) => (
            <Button {...t} variant="ghost" label={`${p().name} Menu`}>
              <Icon of={Ellipsis} />
            </Button>
          )}
          items={[
            {
              label: "Higher Priority",
              description: "Gives the project twice its share of Dream's turns.",
              checked: p().favoured,
              toggle: true,
              onSelect: () => set({ favoured: !p().favoured }),
            },
            { label: "Edit", icon: <Icon of={Pencil} />, divider: true, onSelect: props.onEdit },
            { label: "Open", icon: <Icon of={ExternalLink} />, onSelect: open },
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
      <p class="truncate text-xs text-muted tabular-nums">
        Kept {p().stats.kept} · Liked {p().stats.liked} · Missed Brief {p().stats.missed}
        {p().stats.review === null ? "" : ` · Brief Score ${p().stats.review!.toFixed(1)}/10`}
        {/* A share says nothing of a project that takes every turn or none. */}
        {p().enabled && p().stats.share < 1
          ? ` · ${Math.round(p().stats.share * 100)}% of turns`
          : ""}
      </p>
      <SwitchRow label="Enabled" checked={p().enabled} onChange={(enabled) => set({ enabled })} />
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
      <For
        each={props.ids}
        fallback={
          <Empty compact class="col-span-8">
            No results yet.
          </Empty>
        }
      >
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
