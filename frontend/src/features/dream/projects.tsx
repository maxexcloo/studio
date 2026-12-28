import { useNavigate, useSearchParams } from "@solidjs/router";
import { ArrowUpRight, Images, Pencil, Plus, Sparkles, Trash2, WandSparkles, X } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamProject, DreamProposal } from "../../api/types.gen";
import { kept } from "../../lib/entry";
import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { byName } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { ready } from "../../queries/client";
import {
  useClearInbox,
  useDeletedProjects,
  useDeleteProject,
  useProjects,
  useProposals,
  useRestoreProject,
  useSaveProject,
  useSuggest,
  useUndoDecision,
} from "../../queries/dream-projects";
import { FacetChips } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Empty } from "../../ui/empty";
import { FilterFacets } from "../../ui/filter-facets";
import { FilterPopup } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Section } from "../../ui/section";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { Stats } from "../../ui/stat-table";
import { SwitchRow } from "../../ui/switch";
import { Toolbar } from "../../ui/toolbar";
import { showResults } from "../gallery/show-results";
import { savePrefs } from "./deck-prefs";
import { limitBadges, NO_MODEL } from "./limits";
import { ProjectForm } from "./project-form";
import { useLimitNames } from "./project-limits";
import { projectStats, ProjectSheet, RestoreButton } from "./project-sheet";
import { bringsProject } from "./proposal-diff";
import { type Editing, SuggestedProject } from "./suggestions";

type Sort = "name" | "created";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "created", label: "Created", order: ["Newest First", "Oldest First"] }],
];
const STATUSES = [
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
  { value: "deleted", label: "Deleted" },
];
const GRID = "grid gap-3 md:grid-cols-2";
const [sorting, setSorting] = persisted("library-projects-sort", {
  by: "name" as Sort,
  descending: false,
});

/** Projects A–Z, after those Dream suggests: what Dream works on, how each is going and its share of turns. */
export function Projects() {
  const projects = useProjects();
  const archived = useDeletedProjects();
  const deleted = () => ready(archived) ?? [];
  const proposals = useProposals();
  const suggest = useSuggest();
  const clear = useClearInbox((cleared, restore) =>
    undoable(`Cleared ${count(cleared, "suggestion")}`, restore),
  );
  const [suggestion, setSuggestion] = createSignal<Editing>();
  // Suggestions started here, whose projects stand in their place until the page is left.
  const [started, setStarted] = createSignal<DreamProposal[]>([]);
  const undo = useUndoDecision((p) => setStarted((s) => s.filter((x) => x.id !== p.id)));
  const decided = (p: DreamProposal) => {
    const accepted = p.status === "accepted";
    if (accepted && bringsProject(p)) setStarted((s) => [...s, p]);
    undoable(`${!accepted ? "Declined" : p.projectId ? "Accepted" : "Started"} “${p.title}”`, () =>
      undo.mutate(p.id),
    );
  };
  const [editing, setEditing] = createSignal<DreamProject | "new">();
  const [search] = useSearchParams<{ project?: string }>();
  const open = () => Number(search.project) || undefined;
  const [q, setQ] = kept("projects:q", "");
  const [status, setStatus] = createSignal("");
  const having = (status: string) =>
    status === "deleted"
      ? deleted()
      : projects.data.filter((p) => !status || p.enabled === (status === "enabled"));
  // With the last deleted project restored, the list goes back to the others.
  createEffect(
    () => status() === "deleted" && !deleted().length,
    (none) => void (none && setStatus("")),
  );
  const facets = () => {
    const opts = STATUSES.filter((s) => status() === s.value || having(s.value).length);
    return opts.length > 1 || status() || deleted().length
      ? [{ title: "Status", value: status(), options: opts, onChange: setStatus }]
      : [];
  };
  // Created lists the newest first, as its menu offers that direction first.
  const order = (by: Sort, sign: number) => (a: DreamProject, b: DreamProject) =>
    sign * (by === "created" ? b.id - a.id : byName(a, b));
  const matches = (text: string) => text.toLowerCase().includes(q().trim().toLowerCase());
  // Newest first; a filter by status leaves only projects there are.
  const suggested = createMemo(() =>
    status()
      ? []
      : [
          ...started(),
          ...proposals.data.filter(
            (p) => bringsProject(p) && !started().some((x) => x.id === p.id),
          ),
        ]
          .filter((p) => matches(`${p.title} ${p.why ?? ""}`))
          .sort((a, b) => b.id - a.id),
  );
  const listed = createMemo(() =>
    having(status()).filter((p) => matches(`${p.name} ${p.brief.description}`)),
  );
  const shown = createMemo(() =>
    listed()
      .filter((p) => !suggested().some((x) => x.appliedId === p.id))
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  const Card = (props: { project: DreamProject }) => (
    <ProjectCard
      project={props.project}
      suggestions={
        proposals.data.filter((x) => x.projectId === props.project.id && !bringsProject(x)).length
      }
      onEdit={() => setEditing(props.project)}
      onDeleted={(id) => setStarted((s) => s.filter((x) => x.appliedId !== id))}
    />
  );
  const Cards = () => (
    <div class={GRID}>
      <For each={shown()} keyed={(p) => p.id}>
        {(p) => <Card project={p()} />}
      </For>
    </div>
  );
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Projects"
        count={listed().length ? count(listed().length, "Project") : undefined}
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
            fallback="name"
          />
        }
        filters={
          <FilterPopup
            active={+!!status()}
            disabled={!facets().length && !status()}
            onReset={() => setStatus("")}
          >
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
        tools={
          <Show
            when={proposals.data.length}
            fallback={
              <Button
                variant="ghost"
                label="Suggest Now"
                disabled={suggest.isPending}
                onClick={() => suggest.mutate()}
              >
                <Icon of={Sparkles} />
              </Button>
            }
          >
            <Menu
              label="Suggestions"
              trigger={(t) => <MoreButton {...t} />}
              items={[
                {
                  label: "Suggest Now",
                  description: "Looks for projects and changes.",
                  icon: <Icon of={Sparkles} />,
                  disabled: suggest.isPending,
                  onSelect: () => suggest.mutate(),
                },
                {
                  label: "Clear Suggestions",
                  description: "Changes to projects too.",
                  icon: <Icon of={X} />,
                  disabled: clear.isPending,
                  divider: true,
                  onSelect: () => clear.mutate(),
                },
              ]}
            />
          </Show>
        }
        primary={
          <Button variant="secondary" onClick={() => setEditing("new")}>
            <Icon of={Plus} />
            New Project
          </Button>
        }
      />
      <FacetChips facets={facets()} />
      <Show when={suggested().length}>
        <Section title="Suggested">
          <div class={GRID}>
            <For each={suggested()} keyed={(p) => p.id}>
              {(p) => (
                <Show
                  when={projects.data.find((x) => x.id === p().appliedId)}
                  fallback={
                    <SuggestedProject proposal={p()} onDecided={decided} onEdit={setSuggestion} />
                  }
                >
                  {(project) => <Card project={project()} />}
                </Show>
              )}
            </For>
          </div>
        </Section>
      </Show>
      <Show
        when={shown().length}
        fallback={
          <Show when={!suggested().length}>
            <Empty>{projects.data.length || q() || status() ? "No Matches" : "No Projects"}</Empty>
          </Show>
        }
      >
        <Show when={suggested().length} fallback={<Cards />}>
          <Section title="Your Projects">
            <Cards />
          </Section>
        </Show>
      </Show>
      <ProjectSheet
        id={open()}
        project={[...projects.data, ...deleted()].find((p) => p.id === open())}
        onEdit={setEditing}
        onDecided={decided}
        onEditSuggestion={setSuggestion}
      />
      <ProjectForm project={editing()} onClose={() => setEditing(undefined)} />
      <ProjectForm
        project={suggestion()?.proposal.draft}
        suggestion={suggestion()?.proposal}
        accept={(draft) => suggestion()?.accept(draft)}
        onClose={() => setSuggestion(undefined)}
      />
    </>
  );
}

function ProjectCard(props: {
  project: DreamProject;
  /** How many suggested changes wait on its page. */
  suggestions: number;
  onEdit: () => void;
  onDeleted: (id: number) => void;
}) {
  const save = useSaveProject();
  const restore = useRestoreProject();
  const remove = useDeleteProject((gone) => {
    props.onDeleted(gone.id);
    undoable(`Deleted ${gone.name}`, () => restore.mutate(gone.id));
  });
  const navigate = useNavigate();
  const p = () => props.project;
  const open = () => navigate(`/dream-settings/projects?project=${p().id}`);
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
              href={`/dream-settings/projects?project=${p().id}`}
              class="inline-block max-w-full truncate rounded-sm align-top focus-visible:status-focused pointer-coarse:leading-11"
            >
              {p().name}
            </a>
          </h3>
          <div class="mt-1 flex flex-wrap gap-1.5">
            <Show when={!p().enabled && !p().archived}>
              <Chip size="sm">Disabled</Chip>
            </Show>
            <Show when={p().noModel}>
              <Chip size="sm" tone="warning">
                {NO_MODEL}
              </Chip>
            </Show>
            <Show when={p().favoured}>
              <Chip size="sm">Higher Priority</Chip>
            </Show>
            <Show when={p().unseen}>
              <Chip size="sm" tone="accent">
                {p().unseen} New
              </Chip>
            </Show>
            <Show when={props.suggestions}>
              {(n) => (
                <Chip size="sm" tone="accent">
                  {count(n(), "Suggestion")}
                </Chip>
              )}
            </Show>
            <For each={limitBadges(p().constraints, names)}>
              {(c) => <Chip size="sm">{c}</Chip>}
            </For>
          </div>
        </div>
        <Show when={!p().archived} fallback={<RestoreButton id={p().id} />}>
          <Menu
            label={`${p().name} Actions`}
            trigger={(t) => <MoreButton {...t} for={p().name} />}
            items={[
              {
                label: "Higher Priority",
                description: "Doubles its share of Dream.",
                checked: p().favoured,
                toggle: true,
                onSelect: () => set({ favoured: !p().favoured }),
              },
              { label: "Edit", icon: <Icon of={Pencil} />, divider: true, onSelect: props.onEdit },
              { label: "Open", icon: <Icon of={ArrowUpRight} />, onSelect: open },
              // Its waiting results are judged in the deck, narrowed to it by the deck's own filter.
              ...(p().unseen
                ? [
                    {
                      label: "Show in Dream",
                      icon: <Icon of={WandSparkles} />,
                      onSelect: () => {
                        savePrefs({ kind: "", source: "", model: "", project: String(p().id) });
                        navigate("/dream");
                      },
                    },
                  ]
                : []),
              {
                label: "Show in Gallery",
                icon: <Icon of={Images} />,
                onSelect: () =>
                  void showResults(navigate, {
                    origin: "dream",
                    ref: String(p().id),
                    title: p().name,
                  }),
              },
              {
                label: "Delete",
                icon: <Icon of={Trash2} />,
                danger: true,
                divider: true,
                onSelect: () => remove.mutate({ id: p().id, name: p().name }),
              },
            ]}
          />
        </Show>
      </div>
      <p class="line-clamp-2 text-sm wrap-break-word text-muted">{p().brief.description}</p>
      <Show when={p().coverIds?.length}>
        <Thumbs ids={p().coverIds!} />
      </Show>
      <Stats layout="row" stats={projectStats(p())} />
      <Show when={!p().archived}>
        <SwitchRow label="Enabled" checked={p().enabled} onChange={(enabled) => set({ enabled })} />
      </Show>
    </article>
  );
}

function Thumbs(props: { ids: number[] }) {
  return (
    <div class="grid grid-cols-8 gap-1">
      <For each={props.ids}>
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
