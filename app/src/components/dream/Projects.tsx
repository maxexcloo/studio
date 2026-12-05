// Dream's projects, each opening its sheet, then the Inbox: the changes and new projects Dream
// suggests, to accept as written or after editing, or to decline with a reason Dream learns from.
import { router } from "expo-router";

import { type DreamProposal, useInbox, useInboxActions, useProjects } from "@/data/dreamProjects";
import { Empty } from "@/ui/Empty";
import { notify, prompt } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import type { Field, FormSection } from "@/ui/types";

const REASON = "Optional: what Dream should learn from it.";

const editProposal = (proposal: DreamProposal) =>
  router.push({
    params: { id: String(proposal.projectId ?? "new"), proposal: String(proposal.id) },
    pathname: "/dream/edit/[id]",
  } as never);

function useInboxSections(): FormSection[] {
  const inbox = useInbox();
  const { accept, clear, decline } = useInboxActions();
  const proposals = inbox.data?.proposals ?? [];
  if (proposals.length === 0) return [];
  const refuse = async (proposal: DreamProposal) => {
    const reason = await prompt({ confirm: "Decline", placeholder: REASON, title: "Decline" });
    if (reason !== null)
      decline.mutate(
        { proposal: proposal.id, reason: reason.trim() || undefined },
        { onSuccess: () => notify(`Declined ${proposal.title}`) },
      );
  };
  const clearAll = async () => {
    const reason = await prompt({
      confirm: "Clear",
      placeholder: REASON,
      title: "Clear Suggestions",
    });
    if (reason !== null) clear.mutate(reason.trim() || undefined);
  };
  const button = (
    key: string,
    title: string,
    onPress: () => void,
    destructive?: boolean,
  ): Field => ({
    action: { destructive, key, onPress, title },
    id: key,
    kind: "button",
  });
  return [
    {
      fields: [button("clear", "Clear", () => void clearAll(), true)],
      id: "clear",
      title: `Dream Suggestions (${proposals.length})`,
    },
    ...proposals.map((proposal): FormSection => ({
      fields: [
        ...(proposal.why ? [{ id: "why", kind: "note" as const, text: proposal.why }] : []),
        { id: "name", kind: "value", label: "Project", value: proposal.draft.name },
        { id: "brief", kind: "value", label: "Brief", value: proposal.draft.brief.description },
        button("accept", "Accept", () =>
          accept.mutate(
            { proposal: proposal.id },
            { onSuccess: () => notify(`Accepted ${proposal.title}`) },
          ),
        ),
        button("edit", "Edit", () => editProposal(proposal)),
        button("decline", "Decline", () => void refuse(proposal), true),
      ],
      id: `proposal:${proposal.id}`,
      title: proposal.title,
    })),
  ];
}

export function DreamProjectsScreen() {
  const projects = useProjects();
  const inbox = useInboxSections();
  const list = projects.data?.projects ?? [];
  const rows: Field[] = list.map((project) => ({
    detail: project.enabled ? `Kept ${project.stats.kept}` : "Paused",
    icon: project.favoured ? "like" : "bookmark",
    id: String(project.id),
    kind: "link",
    label: project.name,
    onPress: () =>
      router.push({
        params: { id: String(project.id) },
        pathname: "/dream/projects/[id]",
      } as never),
  }));
  return (
    <Screen below grouped>
      <Header
        action={{
          icon: "add",
          key: "new",
          onPress: () =>
            router.push({ params: { id: "new" }, pathname: "/dream/edit/[id]" } as never),
          title: "New Project",
        }}
        large
        title="Projects"
      />
      {projects.isPending ? (
        <Loading />
      ) : projects.isError ? (
        <Empty
          action={{ key: "retry", onPress: () => void projects.refetch(), title: "Retry" }}
          failed
          title="Projects could not load."
        />
      ) : (
        <FormView
          sections={[
            {
              fields: rows.length
                ? rows
                : [
                    {
                      id: "none",
                      kind: "note",
                      text: "Create a project to steer Dream with a brief, a pinned person and generation limits.",
                    },
                  ],
              id: "projects",
            },
            ...inbox,
          ]}
        />
      )}
    </Screen>
  );
}
