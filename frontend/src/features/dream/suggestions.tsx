import { Check, Pencil, X } from "lucide";
import { For, Show } from "solid-js";

import type { DreamProject, DreamProjectInputInput, DreamProposal } from "../../api/types.gen";
import { ago, count } from "../../lib/format";
import { useDecide, useProjects } from "../../queries/dream-projects";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { TextLink } from "../../ui/text-link";
import { ThumbStrip } from "../viewer/thumb-strip";
import { Words } from "./project-changes";
import { useAnimateName } from "./project-form";
import { useLimitNames } from "./project-limits";
import { acceptLabel, fieldChanges } from "./proposal-diff";
import { About } from "./suggestion-about";

/** A suggestion whose draft is open in the project form, and what accepts it as edited. */
export type Editing = {
  proposal: DreamProposal;
  accept: (draft: DreamProjectInputInput) => void;
};

/** What a suggestion's card tells the page it is on. */
export type SuggestionActions = {
  /** Hears of a decision once it lands, to offer Undo even after the card has gone. */
  onDecided: (p: DreamProposal) => void;
  onEdit: (e: Editing) => void;
};

type Props = SuggestionActions & { proposal: DreamProposal };

/** When it was suggested and, in its last two days, how long it still waits. */
function Age(props: { proposal: DreamProposal }) {
  const days = () =>
    Math.max(1, Math.ceil(((props.proposal.goesAt ?? Infinity) - Date.now()) / 86_400_000));
  return (
    <p class="text-xs text-muted">
      {ago(props.proposal.createdAt)}
      {days() <= 2 ? ` · Goes in ${count(days(), "Day")}` : ""}
    </p>
  );
}

/** Edit, Decline and accepting it, named for what that does. */
function Choices(props: Props) {
  // The notice waits for the decision to land; a refusal reports itself.
  const decide = useDecide((p) => props.onDecided(p));
  const busy = () => decide.isPending || props.proposal.status !== "pending";
  const decline = (reason?: string) =>
    decide.mutate({ id: props.proposal.id, action: "dismiss", reason });
  return (
    <div class="flex flex-wrap justify-end gap-2">
      <Button
        variant="ghost"
        size="sm"
        disabled={busy()}
        onClick={() => {
          const { id } = props.proposal;
          props.onEdit({
            proposal: props.proposal,
            accept: (draft) => decide.mutate({ id, action: "accept", draft }),
          });
        }}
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
        <Button variant="secondary" size="sm" disabled={busy()} onClick={() => decline()}>
          <Icon of={X} />
          Decline
        </Button>
      </ContextMenu>
      <Button
        size="sm"
        disabled={busy()}
        onClick={() => decide.mutate({ id: props.proposal.id, action: "accept" })}
      >
        {acceptLabel(props.proposal)}
        <Icon of={Check} />
      </Button>
    </div>
  );
}

/** A project Dream suggests: the pictures behind it, its name and why. */
export function SuggestedProject(props: Props) {
  return (
    <article class="flex flex-col gap-3 rounded-lg bg-(--card-surface) p-4">
      <div>
        <h3 class="text-base font-medium wrap-break-word">{props.proposal.title}</h3>
        <Age proposal={props.proposal} />
      </div>
      <Show when={props.proposal.evidence?.length}>
        <div class="overflow-x-auto no-scrollbar">
          <ThumbStrip ids={props.proposal.evidence ?? []} />
        </div>
      </Show>
      <p class="line-clamp-2 flex-1 text-sm wrap-break-word text-muted" title={props.proposal.why}>
        {props.proposal.why}
      </p>
      <Choices {...props} />
    </article>
  );
}

/** A change suggested to `project`, which it links to: why, with each field's words as it changes them. */
export function SuggestedChange(props: Props & { project: DreamProject }) {
  const projects = useProjects();
  const names = useLimitNames();
  const template = useAnimateName();
  const changes = () => fieldChanges(props.project, props.proposal.draft, names, template);
  // The project a merge folds into this one and archives.
  const folded = () => projects.data.find((x) => x.id === props.proposal.mergeId);
  return (
    <article class="space-y-3 rounded-lg bg-(--card-surface) p-4">
      <div>
        <h4 class="text-base font-medium wrap-break-word">{props.proposal.title}</h4>
        <p class="text-sm">
          <TextLink href={`/dream-settings/projects?project=${props.project.id}`}>
            {props.project.name}
          </TextLink>
        </p>
        <Age proposal={props.proposal} />
      </div>
      <p class="text-sm wrap-break-word text-muted">{props.proposal.why}</p>
      <About proposal={props.proposal} />
      <Show when={props.proposal.evidence?.length}>
        <div class="overflow-x-auto no-scrollbar">
          <ThumbStrip ids={props.proposal.evidence ?? []} />
        </div>
      </Show>
      <div class="space-y-2 rounded-md bg-default p-3 text-sm leading-relaxed empty:hidden">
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
                <Words before={c.before} after={c.after} />
              </p>
            </div>
          )}
        </For>
      </div>
      <Choices {...props} />
    </article>
  );
}
