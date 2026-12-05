import { Alert, Button, Group, Stack } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { dreamViews } from "studio-web/dream";
import type { DreamProposal } from "studio-web/types";

import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup } from "../../ui/SettingRows";
import { StackedPhoneModal } from "../../ui/StackedPhoneModal";
import { ReasonDialog, useDecide } from "./InboxActions";
import { InboxProposal } from "./InboxProposal";
import type { DreamProject } from "./ProjectFields";
import { ProjectForm } from "./ProjectForm";

/**
 * Proposals as cards, each accepted as proposed, edited in the project form then accepted, or
 * declined: at once, or with a reason after a hold. `projects` give brief edits their current
 * text to compare with.
 */
export function ProposalList({
  proposals,
  projects,
}: {
  proposals: DreamProposal[];
  projects: DreamProject[];
}) {
  const decide = useDecide();
  const [editing, setEditing] = useState<DreamProposal | null>(null);
  const [reasoning, setReasoning] = useState<DreamProposal | null>(null);
  const running = (proposal: DreamProposal, action: "accept" | "dismiss") =>
    decide.isPending &&
    decide.variables.proposal.id === proposal.id &&
    decide.variables.action === action;
  const dialogOpen = editing !== null || reasoning !== null;
  return (
    <>
      <Stack gap="sm">
        {proposals.map((proposal) => (
          <InboxProposal
            key={proposal.id}
            proposal={proposal}
            project={projects.find((project) => project.id === proposal.projectId)}
            accepting={running(proposal, "accept")}
            declining={!reasoning && running(proposal, "dismiss")}
            onAccept={() => decide.mutate({ proposal, action: "accept" })}
            onEdit={() => {
              decide.reset();
              setEditing(proposal);
            }}
            onDecline={() => decide.mutate({ proposal, action: "dismiss" })}
            onReason={() => {
              decide.reset();
              setReasoning(proposal);
            }}
          />
        ))}
      </Stack>
      {!dialogOpen && decide.error && <Alert color="red">{decide.error.message}</Alert>}
      <StackedPhoneModal
        opened={editing !== null}
        title={editing?.title ?? ""}
        onClose={() => setEditing(null)}
      >
        {editing && (
          <ProjectForm
            key={editing.id}
            initial={editing.draft}
            action="Accept"
            pending={decide.isPending}
            error={decide.error?.message}
            onSubmit={(draft) =>
              decide.mutate(
                { proposal: editing, action: "accept", draft },
                { onSuccess: () => setEditing(null) },
              )
            }
            onClose={() => setEditing(null)}
          />
        )}
      </StackedPhoneModal>
      <ReasonDialog
        title="Decline"
        action="Decline"
        opened={reasoning !== null}
        pending={decide.isPending}
        error={decide.error?.message}
        onConfirm={(reason) =>
          reasoning &&
          decide.mutate(
            { proposal: reasoning, action: "dismiss", reason },
            { onSuccess: () => setReasoning(null) },
          )
        }
        onClose={() => setReasoning(null)}
      />
    </>
  );
}

/**
 * Dream › Projects' Inbox, below the projects: what Dream proposes, Suggest Now to ask for more,
 * and Clear, which declines them all with an optional reason.
 */
export function ProjectInbox({ projects }: { projects: DreamProject[] }) {
  const inbox = useQuery(dreamViews.inbox());
  const [clearing, setClearing] = useState(false);
  const suggest = useMutation({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/suggest"),
  });
  const clear = useMutation({
    meta: { inlineError: true },
    mutationFn: (reason: string) =>
      api.request("POST /api/plugins/dream/inbox/clear", { body: reason ? { reason } : {} }),
    onSuccess: () => setClearing(false),
  });
  const proposals = inbox.data?.proposals ?? [];
  if (inbox.isError) return <Alert color="red">{inbox.error.message}</Alert>;
  return (
    <SettingGroup
      title={proposals.length ? `Dream Suggestions (${proposals.length})` : "Dream Suggestions"}
      toolbar={
        <Group gap="xs" wrap="nowrap">
          <Button
            size="compact-sm"
            variant="subtle"
            color="gray"
            disabled={suggest.isPending || inbox.isPending}
            onClick={() => suggest.mutate()}
          >
            Suggest Now
          </Button>
          {proposals.length > 0 && (
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              aria-label="Clear Suggestions"
              onClick={() => {
                clear.reset();
                setClearing(true);
              }}
            >
              Clear
            </Button>
          )}
        </Group>
      }
    >
      {proposals.length ? (
        <ProposalList proposals={proposals} projects={projects} />
      ) : inbox.isPending ? (
        <LoadingState label="Loading Suggestions" />
      ) : (
        <EmptyState inline>No suggestions.</EmptyState>
      )}
      <ReasonDialog
        title="Clear Suggestions"
        action="Clear"
        opened={clearing}
        pending={clear.isPending}
        error={clear.error?.message}
        onConfirm={(reason) => clear.mutate(reason)}
        onClose={() => setClearing(false)}
      />
    </SettingGroup>
  );
}
