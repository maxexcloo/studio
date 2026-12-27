import { useNavigate, useSearchParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Check, Pencil, Sparkles, X } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { DreamProjectInput, DreamProjectInputInput, DreamProposal } from "../../api/types.gen";
import { kept } from "../../lib/entry";
import { ago, count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { collate } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import {
  useClearSuggestions,
  useDecide,
  useProjects,
  useProposals,
  useSuggest,
  useUndoDecision,
} from "../../queries/dream-projects";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { askText } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { FilterFacets } from "../../ui/filter-facets";
import { FilterPopup } from "../../ui/filter-popup";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { Toolbar } from "../../ui/toolbar";
import { ThumbStrip } from "../viewer/thumb-strip";
import { Words } from "./project-changes";
import { ProjectForm, useAnimateName } from "./project-form";
import { useLimitNames } from "./project-limits";
import { fieldChanges } from "./proposal-diff";

/** A suggestion's draft open in the project form, and what accepts it as edited. */
type Editing = { draft: DreamProjectInput; accept: (draft: DreamProjectInputInput) => void };

type Sort = "suggested" | "title";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "suggested", label: "Suggested", order: ["Newest First", "Oldest First"] }],
  [{ value: "title", label: "Title" }],
];
const [sorting, setSorting] = persisted("library-suggestions-sort", {
  by: "suggested" as Sort,
  descending: false,
});

/**
 * Dream Suggestions: brief changes Dream proposes from your ratings, each with its evidence;
 * `?for=` keeps to one project's. `others` are suggestions of other parts, such as Taste's
 * tidy-ups, listed last while no project is picked; `otherCount` counts them.
 */
export function Suggestions(props: { others?: JSX.Element; otherCount?: number }) {
  const proposals = useProposals();
  const suggest = useSuggest();
  const undo = useUndoDecision();
  const clear = useClearSuggestions((cleared, restore) =>
    undoable(`Cleared ${count(cleared, "suggestion")}`, restore),
  );
  const [q, setQ] = kept("suggestions:q", "");
  const [editing, setEditing] = createSignal<Editing>();
  const projects = useProjects();
  const navigate = useNavigate();
  const [search] = useSearchParams<{ for?: string }>();
  const only = () => projects.data.find((x) => x.id === Number(search.for));
  // Suggested lists the newest first, as its menu offers that direction first.
  const order = (by: Sort, sign: number) => (a: DreamProposal, b: DreamProposal) =>
    sign *
    (by === "suggested" ? b.createdAt - a.createdAt || b.id - a.id : collate(a.title, b.title));
  const shown = createMemo(() =>
    proposals.data
      .filter(
        (p) =>
          (!only() || p.projectId === only()!.id) &&
          `${p.title} ${p.why} ${projects.data.find((x) => x.id === p.projectId)?.name ?? ""}`
            .toLowerCase()
            .includes(q().trim().toLowerCase()),
      )
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  // The projects with suggestions, A–Z; one alone leaves nothing to narrow to.
  const suggested = () =>
    projects.data
      .filter((x) => proposals.data.some((p) => p.projectId === x.id))
      .map((x) => ({ value: String(x.id), label: x.name }))
      .sort((a, b) => collate(a.label, b.label));
  const narrow = (id: string) =>
    navigate(`/dream-settings/suggestions${id ? `?for=${id}` : ""}`, { replace: true });
  return (
    <div class="flex w-full flex-1 flex-col space-y-3 pb-8">
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Suggestions"
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
            fallback="suggested"
          />
        }
        filters={
          <FilterPopup
            active={+!!only()}
            onReset={() => narrow("")}
            // Greyed with nothing to filter by, as the gallery's.
            disabled={suggested().length < 2 && !only()}
          >
            <FilterFacets
              facets={[
                {
                  title: "Project",
                  value: only() ? String(only()!.id) : "",
                  options: suggested(),
                  onChange: narrow,
                },
              ]}
            />
          </FilterPopup>
        }
        primary={
          <Button variant="secondary" disabled={suggest.isPending} onClick={() => suggest.mutate()}>
            <Icon of={Sparkles} />
            Suggest Now
          </Button>
        }
        tools={
          <Show when={(proposals.data.length || props.otherCount) && !only()}>
            <Menu
              label="Suggestions Actions"
              trigger={(t) => <MoreButton {...t} />}
              items={[
                {
                  label: "Clear Suggestions",
                  icon: <Icon of={X} />,
                  disabled: clear.isPending,
                  onSelect: () => clear.mutate(),
                },
              ]}
            />
          </Show>
        }
        after={
          <ActiveFilters active={only()} inline>
            <FilterChip
              label={only()?.name ?? ""}
              onRemove={() => navigate("/dream-settings/suggestions", { replace: true })}
            />
          </ActiveFilters>
        }
      />
      <Show when={proposals.data.length || props.otherCount}>
        <p class="text-sm text-muted">Nothing changes until you accept it.</p>
      </Show>
      <For
        each={shown()}
        keyed={(p) => p.id}
        fallback={
          proposals.data.length ? (
            <Empty>No Matches</Empty>
          ) : (
            <Show when={!props.otherCount}>
              <Empty>No Suggestions</Empty>
            </Show>
          )
        }
      >
        {(p) => <Proposal proposal={p()} undo={(id) => undo.mutate(id)} edit={setEditing} />}
      </For>
      <Show when={!only()}>{props.others}</Show>
      <ProjectForm
        project={editing()?.draft}
        accept={(draft) => editing()?.accept(draft)}
        onClose={() => setEditing(undefined)}
      />
    </div>
  );
}

const KINDS: Record<string, string> = {
  merge: "Merge",
  project: "New Project",
  restore: "Restore",
};
/** How long a suggestion in its last two days still waits. */
const goes = (at = Infinity) => {
  const days = Math.max(1, Math.ceil((at - Date.now()) / 86_400_000));
  return days <= 2 ? `Goes in ${count(days, "Day")}` : "";
};

function Proposal(props: {
  proposal: DreamProposal;
  undo: (id: number) => void;
  edit: (e: Editing) => void;
}) {
  const projects = useProjects();
  // The notice waits for the decision to land; a refusal reports itself.
  const decide = useDecide((p) =>
    undoable(`${p.status === "accepted" ? "Accepted" : "Declined"} “${p.title}”`, () =>
      props.undo(p.id),
    ),
  );
  const names = useLimitNames();
  const template = useAnimateName();
  const changes = () => fieldChanges(project(), props.proposal.draft, names, template);
  const project = () => projects.data.find((x) => x.id === props.proposal.projectId);
  // The project a merge folds into this one and archives.
  const folded = () => projects.data.find((x) => x.id === props.proposal.mergeId);
  const decline = (reason?: string) =>
    decide.mutate({ id: props.proposal.id, action: "dismiss", reason });
  return (
    <article class="max-w-3xl space-y-3 rounded-lg bg-(--card-surface) p-4">
      <div>
        <h3 class="text-base font-medium wrap-break-word">{props.proposal.title}</h3>
        <p class="text-xs wrap-break-word text-muted">
          {[
            KINDS[props.proposal.kind] ?? project()?.name,
            ago(props.proposal.createdAt),
            goes(props.proposal.goesAt),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <p class="text-sm wrap-break-word text-muted">{props.proposal.why}</p>
      <Show when={props.proposal.scope}>
        <p class="text-sm wrap-break-word">{props.proposal.scope}</p>
      </Show>
      <Show when={props.proposal.examples?.length}>
        <ul class="list-disc space-y-0.5 pl-5 text-sm wrap-break-word">
          <For each={props.proposal.examples}>{(e) => <li>{e}</li>}</For>
        </ul>
      </Show>
      <Show when={props.proposal.evidence?.length}>
        <ThumbStrip ids={props.proposal.evidence ?? []} />
      </Show>
      <div class="space-y-2 rounded-md bg-default p-3 text-sm leading-relaxed">
        <Show when={folded()}>
          {(f) => (
            <div>
              <p class="text-xs text-muted">Folds In {f().name}</p>
              <p class="text-muted line-through">{f().brief.description}</p>
            </div>
          )}
        </Show>
        <For each={changes()}>
          {(c) => (
            <div>
              <p class="text-xs text-muted">{c.label}</p>
              <p>
                {/* Without a project to change, the brief is all new and reads plain. */}
                <Show when={project()} fallback={c.after}>
                  <Words before={c.before} after={c.after} />
                </Show>
              </p>
            </div>
          )}
        </For>
      </div>
      <div class="flex flex-wrap justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            props.edit({
              draft: props.proposal.draft,
              accept: (draft) => decide.mutate({ id: props.proposal.id, action: "accept", draft }),
            })
          }
        >
          <Icon of={Pencil} />
          Edit
        </Button>
        {/* Decline acts at once; holding it asks why first. */}
        <ContextMenu
          items={() => [
            {
              label: "Decline With Reason…",
              description: "Says why, to steer later ones.",
              icon: <Icon of={X} />,
              onSelect: () =>
                askText({
                  title: "Decline With Reason",
                  label: "Reason",
                  action: "Decline",
                  placeholder: "Reason (Optional)",
                  optional: true,
                  run: (reason) => decline(reason || undefined),
                }),
            },
          ]}
        >
          <Button variant="secondary" size="sm" onClick={() => decline()}>
            <Icon of={X} />
            Decline
          </Button>
        </ContextMenu>
        <Button
          size="sm"
          onClick={() => decide.mutate({ id: props.proposal.id, action: "accept" })}
        >
          Accept
          <Icon of={Check} />
        </Button>
      </div>
    </article>
  );
}
