import { createSignal, For, Show } from "solid-js";

import type { DreamProposal } from "../../../api/types.gen";
import { settle } from "../../../queries/client/client";
import { useProjects } from "../../../queries/plugins/projects";
import { undoDecision, useProposals } from "../../../queries/plugins/suggestions";
import { EachOpening } from "../../../ui/layers/opening";
import { undoable } from "../../../ui/notices/undo";
import { Section } from "../../../ui/rows/section";
import { ProjectForm } from "./project-form";
import { bringsProject } from "./proposal-diff";
import { type Editing, SuggestedChange, SuggestedProject } from "./suggestions";

/** What Dream suggests, newest first: projects to start, then changes to those there are. */
export function DreamSuggestions() {
  const proposals = useProposals();
  const projects = useProjects();
  const [editing, setEditing] = createSignal<Editing>();
  const decided = (p: DreamProposal) =>
    undoable(
      `${p.status !== "accepted" ? "Declined" : bringsProject(p) ? "Started" : "Accepted"} “${p.title}”`,
      () => void settle([undoDecision(p.id)]),
    );
  const newest = (brings: boolean) =>
    proposals.data.filter((p) => bringsProject(p) === brings).sort((a, b) => b.id - a.id);
  const started = () => newest(true);
  const changes = () =>
    newest(false).flatMap((proposal) => {
      const project = projects.data.find((p) => p.id === proposal.projectId);
      return project ? [{ proposal, project }] : [];
    });
  return (
    <>
      <Show when={started().length}>
        <Section title="Projects">
          <div class="grid gap-3 md:grid-cols-2">
            <For each={started()} keyed={(p) => p.id}>
              {(p) => <SuggestedProject proposal={p()} onDecided={decided} onEdit={setEditing} />}
            </For>
          </div>
        </Section>
      </Show>
      <Show when={changes().length}>
        <Section title="Changes to Projects">
          <For each={changes()} keyed={(c) => c.proposal.id}>
            {(c) => (
              <SuggestedChange
                proposal={c().proposal}
                project={c().project}
                onDecided={decided}
                onEdit={setEditing}
              />
            )}
          </For>
        </Section>
      </Show>
      <EachOpening of={editing()} onClose={() => setEditing(undefined)}>
        {({ proposal, accept }, opening) => (
          <ProjectForm
            {...opening}
            project={proposal.draft}
            suggestion={proposal}
            accept={accept}
          />
        )}
      </EachOpening>
    </>
  );
}
