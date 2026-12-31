import { useNavigate, useSearchParams } from "@solidjs/router";
import { ArrowUpRight, Images, Pencil, Plus, Trash2, WandSparkles } from "lucide";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { DreamProject } from "../../../api/types.gen";
import { openNewProject, plainDraft } from "../../../app/openers/new-project";
import { SuggestionsButton } from "../../../app/openers/suggestions-button";
import { kept } from "../../../lib/history/entry";
import { byName } from "../../../lib/lists/sort";
import { persisted } from "../../../lib/saved/persisted";
import { count } from "../../../lib/values/format";
import { ready } from "../../../queries/client/client";
import { useProjects } from "../../../queries/plugins/projects";
import { useProposals } from "../../../queries/plugins/suggestions";
import { Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { Chip } from "../../../ui/buttons/chips";
import { SwitchRow } from "../../../ui/fields/switch";
import { FacetChips } from "../../../ui/filters/active-filters";
import { FilterFacets } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { EachOpening } from "../../../ui/layers/opening";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { Menu, MoreButton } from "../../../ui/menus/menu";
import { SortMenu, type SortChoice } from "../../../ui/menus/sort-menu";
import { undoable } from "../../../ui/notices/undo";
import { Stats } from "../../../ui/rows/stat-table";
import { showResults } from "../../items/send/show-results";
import { savePrefs } from "../cards/deck-prefs";
import { NO_FILTERS } from "../cards/state";
import {
  useDeletedProjects,
  useDeleteProject,
  useEditProject,
  useRestoreProject,
} from "../queries/projects";
import { limitBadges, NO_MODEL } from "./limits";
import { ProjectForm } from "./project-form";
import { useLimitNames } from "./project-limits";
import { projectStats, ProjectSheet, RestoreButton } from "./project-sheet";
import { bringsProject } from "./proposal-diff";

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
const [sorting, setSorting] = persisted("library-projects-sort", {
  by: "name" as Sort,
  descending: false,
});

/** Projects A–Z: what Dream works on, how each is going and its share of turns. */
export function Projects() {
  const projects = useProjects();
  const archived = useDeletedProjects();
  const deleted = () => ready(archived) ?? [];
  const proposals = useProposals();
  const [editing, setEditing] = createSignal<DreamProject>();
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
  const listed = createMemo(() =>
    having(status()).filter((p) => matches(`${p.name} ${p.brief.description}`)),
  );
  const shown = createMemo(() => listed().sort(order(sorting.by, sorting.descending ? -1 : 1)));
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
        tools={<SuggestionsButton count={proposals.data.length} />}
        primary={
          <Button variant="secondary" onClick={() => openNewProject({ draft: plainDraft() })}>
            <Icon of={Plus} />
            New Project
          </Button>
        }
      />
      <FacetChips facets={facets()} onReset={() => setStatus("")} />
      <Show
        when={shown().length}
        fallback={
          <Empty>{projects.data.length || q() || status() ? "No Matches" : "No Projects"}</Empty>
        }
      >
        <div class="grid gap-3 md:grid-cols-2">
          <For each={shown()} keyed={(p) => p.id}>
            {(p) => (
              <ProjectCard
                project={p()}
                suggestions={
                  proposals.data.filter((x) => x.projectId === p().id && !bringsProject(x)).length
                }
                onEdit={() => setEditing(p())}
              />
            )}
          </For>
        </div>
      </Show>
      <ProjectSheet
        id={open()}
        project={[...projects.data, ...deleted()].find((p) => p.id === open())}
        onEdit={setEditing}
      />
      <EachOpening of={editing()} onClose={() => setEditing(undefined)}>
        {(project, opening) => <ProjectForm {...opening} project={project} />}
      </EachOpening>
    </>
  );
}

function ProjectCard(props: {
  project: DreamProject;
  /** How many suggested changes wait on its page. */
  suggestions: number;
  onEdit: () => void;
}) {
  const edit = useEditProject();
  const restore = useRestoreProject();
  const remove = useDeleteProject((gone) =>
    undoable(`Deleted ${gone.name}`, () => restore.mutate(gone.id)),
  );
  const navigate = useNavigate();
  const p = () => props.project;
  const open = () => navigate(`/dream-settings/projects?project=${p().id}`);
  const openDream = () => {
    savePrefs({ ...NO_FILTERS, kind: "", project: String(p().id) });
    navigate("/dream");
  };
  const names = useLimitNames();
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
          <div class="mt-1 flex flex-wrap gap-1.5 pointer-coarse:gap-y-3">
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
              <Chip
                size="sm"
                tone="accent"
                title={p().archived ? undefined : "Show in Dream"}
                onClick={p().archived ? undefined : openDream}
              >
                {p().unseen} New
              </Chip>
            </Show>
            <Show when={props.suggestions}>
              {(n) => (
                <Chip
                  size="sm"
                  tone="accent"
                  title="Open Suggestions"
                  onClick={() => navigate("/dream-settings/suggestions")}
                >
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
                label: "Edit",
                icon: <Icon of={Pencil} />,
                onSelect: props.onEdit,
              },
              {
                label: "Open",
                icon: <Icon of={ArrowUpRight} />,
                onSelect: open,
              },
              // Its waiting results are judged in the deck, narrowed to it by the deck's own filter.
              ...(p().unseen
                ? [
                    {
                      label: "Show in Dream",
                      icon: <Icon of={WandSparkles} />,
                      onSelect: openDream,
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
        <SwitchRow
          label="Enabled"
          checked={p().enabled}
          onChange={(enabled) => edit(p(), { enabled })}
        />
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
