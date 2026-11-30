import {
  Alert,
  AspectRatio,
  Badge,
  Button,
  Center,
  Group,
  Modal,
  SimpleGrid,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import type { ChangeBy, Project, ProjectChange } from "../../../../shared/projects";
import { api, post } from "../../api";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { closeWhenTop } from "../../ui/popupClicks";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { usePhone } from "../../ui/usePhone";
import { type ComparisonViewerChoice, type Verdict, comparisonViewerChoices } from "./choices";
import { type PairDeckCard, deckCards } from "./deck";
import { Thumbnail } from "./DiscardedDreams";
import { useJudge } from "./DreamDeck";
import { DreamResultViewer } from "./DreamResultViewer";
import {
  ProjectEnabled,
  ProjectFlags,
  ProjectMoreTurns,
  ProjectStatsLine,
  ProjectTaste,
  constraintBadges,
} from "./ProjectCard";
import { ProjectPins, briefFields, useProjectThemes } from "./ProjectForm";
import { BriefDiff, ProposalList } from "./ProjectInbox";
import {
  type DreamItem,
  chatChoicesQuery,
  comparisonVotes,
  dreamQuery,
  inboxQuery,
  keepRatesQuery,
  projectPath,
  projectResultsQuery,
  projectsQuery,
} from "./queries";

const byNames: Record<ChangeBy, string> = { you: "You", chat: "Chat", dream: "Dream" };
const fieldNames: Record<string, string> = {
  ...Object.fromEntries(briefFields.map(([key, label]) => [key, label])),
  name: "Name",
  loras: "Favourite LoRAs",
  cards: "Pinned Cards",
  constraints: "Generation Limits",
  paused: "Status",
  favoured: "Higher Priority",
  localTaste: "Contribute to Taste",
  created: "Created",
  animationTheme: "Animation Theme",
};

/**
 * One change: who made it and when, why Dream proposed it, the words it changed, and Undo on the
 * latest.
 */
function ChangeRow({
  change,
  undo,
}: {
  change: ProjectChange;
  undo?: { pending: boolean; run: () => void };
}) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs" align="flex-start" role="listitem">
      <Stack gap={0} miw={0}>
        <Text size="sm">
          {[
            byNames[change.by],
            change.fields.map((field) => fieldNames[field] ?? field).join(", "),
            ...(change.undone ? ["Undone"] : []),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <Text size="xs" c="dimmed">
          {[formatDateTime(change.at), change.why].filter(Boolean).join(" · ")}
        </Text>
        {Object.entries(change.text || {}).map(([field, { before, after }]) => (
          <BriefDiff key={field} label={fieldNames[field] ?? field} before={before} after={after} />
        ))}
      </Stack>
      {undo && (
        <Button
          size="compact-sm"
          variant="subtle"
          leftSection={<icons.undo size={14} />}
          loading={undo.pending}
          onClick={undo.run}
        >
          Undo
        </Button>
      )}
    </Group>
  );
}

/**
 * The project's results, newest first, a page at a time, each opening the viewer: one still waiting
 * for a verdict offers Dream's, the rest their item actions.
 */
function Results({ projectId }: { projectId: string }) {
  const results = useInfiniteQuery(projectResultsQuery(projectId));
  const { data: dream } = useQuery(dreamQuery);
  const [viewing, setViewing] = useState<string | null>(null);
  const judge = useJudge(() => undefined);
  if (results.isPending) return <LoadingState label="Loading Results" />;
  if (!results.data)
    return (
      <Alert color="red" title="Couldn't Load Results">
        <Stack gap="sm" align="flex-start">
          {results.error?.message}
          <Button
            size="compact-sm"
            variant="default"
            disabled={results.isFetching}
            onClick={() => void results.refetch()}
          >
            Retry
          </Button>
        </Stack>
      </Alert>
    );
  const items = results.data.pages.flatMap((page) => page.items);
  if (!items.length) return <EmptyState fill>No Results</EmptyState>;
  const ready = dream?.unseen.find(
    ({ id, dream }) => id === viewing && dream?.projectId === projectId,
  );
  const current = items.find(({ id }) => id === viewing) ?? ready;
  if (viewing && !current) setViewing(null);
  const waitingPair = current?.dream?.state === "unseen" && current.dream.pair;
  const readyPair = waitingPair && ready?.dream?.pair?.id;
  const card =
    current && dream && readyPair
      ? deckCards(
          dream.unseen.filter(({ dream }) => dream?.pair?.id === readyPair),
          {
            depth: 1,
            media: current.type,
          },
        )[0]
      : undefined;
  const comparison = card?.kind === "pair" ? card : undefined;
  const inspectOnly = waitingPair && (!ready || (readyPair && !comparison));
  function answer(card: PairDeckCard, item: DreamItem, choice: ComparisonViewerChoice) {
    const side = card.items.findIndex(({ id }) => id === item.id);
    const verdict = choice === "keep" || choice === "like" ? comparisonVotes[side] : choice;
    judge.mutate(
      {
        card,
        verdict,
        ...(verdict === "neither" && { passReason: "skip" as const }),
        ...(choice === "like" && { superLike: true }),
      },
      { onSuccess: () => setViewing(null) },
    );
  }
  function act(item: DreamItem, verdict: Verdict) {
    // A disliked result leaves the project's results, so the viewer moves on.
    if (verdict === "discard") {
      const index = items.indexOf(item);
      setViewing((items[index + 1] || items[index - 1])?.id ?? null);
    }
    judge.mutate({ card: { kind: "dream", key: item.id, item }, verdict });
  }
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 3, sm: 4 }} spacing={6}>
        {items.map((item) => (
          <UnstyledButton
            key={item.id}
            aria-label={`View ${item.title || item.prompt || "Dream Result"}`}
            style={{ borderRadius: "var(--mantine-radius-md)", overflow: "hidden" }}
            onClick={() => setViewing(item.id)}
          >
            <AspectRatio ratio={1}>
              <Thumbnail item={item} />
            </AspectRatio>
          </UnstyledButton>
        ))}
      </SimpleGrid>
      {results.isFetchNextPageError && (
        <Alert color="red" title="Couldn't Load More Results">
          {results.error?.message}
        </Alert>
      )}
      {results.hasNextPage && (
        <Center>
          <Button
            variant="default"
            size="compact-sm"
            disabled={results.isFetchingNextPage}
            onClick={() => void results.fetchNextPage()}
          >
            {results.isFetchNextPageError ? "Retry Loading" : "Load More"}
          </Button>
        </Center>
      )}
      {current && (
        <DreamResultViewer
          item={current}
          items={comparison?.items ?? items}
          sideBySide={Boolean(comparison) && current.type === "image"}
          itemLabel={
            comparison
              ? ({ id }) =>
                  comparison.items.find((item) => item.id === id)?.dream?.pair?.label ?? ""
              : undefined
          }
          navigate={(item) => setViewing(item.id)}
          close={() => setViewing(null)}
          actions={
            comparison
              ? comparisonViewerChoices(
                  comparison,
                  (choice) => answer(comparison, current, choice),
                  judge.isPending,
                )
              : inspectOnly
                ? { label: "Dream Actions", groups: [], labelled: [] }
                : undefined
          }
          act={
            current.dream?.state === "unseen" && !comparison && !inspectOnly
              ? (choice) => act(current, choice)
              : undefined
          }
          pending={judge.isPending}
        />
      )}
    </Stack>
  );
}

/** The chats attached to the project, named as their chats named their work, each with Detach. */
function Chats({ project }: { project: Project }) {
  const client = useQueryClient();
  const attached = (useQuery(projectsQuery).data?.chats || []).filter(
    (entry) => entry.projectId === project.id,
  );
  const named = useQuery({ ...chatChoicesQuery, enabled: attached.length > 0 });
  const detach = useMutation({
    mutationFn: (chat: string) => post("/api/dream/projects/attach", { chat, projectId: null }),
    onSettled: () => client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
  });
  return (
    <SettingGroup title="Chats">
      {attached.length ? (
        attached.map(({ chat, at }) => (
          <SettingRow
            key={chat}
            label={
              <span style={{ overflowWrap: "anywhere" }}>
                {named.data?.chats.find((entry) => entry.chat === chat)?.title ||
                  `Chat ${chat.slice(0, 8)}`}
              </span>
            }
            description={`Last used ${formatDateTime(at)}`}
          >
            <Button
              size="compact-sm"
              variant="default"
              loading={detach.isPending && detach.variables === chat}
              onClick={() => detach.mutate(chat)}
            >
              Detach
            </Button>
          </SettingRow>
        ))
      ) : (
        <EmptyState fill>No Chats</EmptyState>
      )}
    </SettingGroup>
  );
}

function ProjectDetail({
  project,
  projects,
  profileLabel,
}: {
  project: Project;
  projects: Project[];
  profileLabel: (id: string) => string;
}) {
  const client = useQueryClient();
  const stats = useQuery(projectsQuery).data?.stats[project.id];
  const themes = useProjectThemes();
  const proposals = (useQuery(inboxQuery).data?.proposals || []).filter(
    (proposal) => proposal.projectId === project.id,
  );
  const undo = useMutation({
    mutationFn: () => api<{ project: Project }>(projectPath(project, "undo"), { method: "POST" }),
    onSuccess: () => client.invalidateQueries({ queryKey: keepRatesQuery.queryKey }),
    onSettled: () => client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
  });
  const badges = constraintBadges(project, profileLabel);
  const changes = project.changes || [];
  const brief = briefFields.filter(([key]) => project.brief[key]);
  return (
    <Stack gap="lg">
      <ProjectStatsLine project={project} stats={stats} />
      <SettingGroup title="Status">
        <SettingRow label="Enabled" description="Dream generates image series for this project.">
          <ProjectEnabled project={project} label="Enabled" />
        </SettingRow>
        <SettingRow
          label="Higher Priority"
          description="Gives this project twice as many Dream turns."
        >
          <ProjectMoreTurns project={project} />
        </SettingRow>
        <SettingRow
          label="Contribute to Taste"
          description="Let future verdicts teach your account-wide Taste. The project keeps its ratings either way."
        >
          <ProjectTaste project={project} />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Animation">
        <SettingRow
          label="Theme"
          description="Dream animates liked images when videos are enabled."
        >
          <Text size="sm">
            {themes.find(({ value }) => value === project.animationTheme)?.label || "Automatic"}
          </Text>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Creative Brief">
        <Stack gap={4}>
          {brief.map(([key, label]) => (
            <Text key={key} size="sm">
              <Text span c="dimmed" size="sm">
                {label}:{" "}
              </Text>
              {project.brief[key]}
            </Text>
          ))}
          {project.brief.loras?.length ? (
            <Text size="sm">
              <Text span c="dimmed" size="sm">
                Favourite LoRAs:{" "}
              </Text>
              {project.brief.loras.join(", ")}
            </Text>
          ) : null}
          {!brief.length && !project.brief.loras?.length && (
            <Text size="sm" c="dimmed">
              No brief yet.
            </Text>
          )}
        </Stack>
      </SettingGroup>
      <ProjectPins cards={project.cards} />
      <SettingGroup title="Generation Limits">
        <Group gap={6}>
          {badges.length ? (
            badges.map((badge) => (
              <Badge key={badge} color="gray">
                {badge}
              </Badge>
            ))
          ) : (
            <Text size="sm" c="dimmed">
              No limits set.
            </Text>
          )}
        </Group>
      </SettingGroup>
      {proposals.length > 0 && (
        <SettingGroup title={`Proposals (${proposals.length})`}>
          <ProposalList proposals={proposals} projects={projects} />
        </SettingGroup>
      )}
      <SettingGroup title="Results">
        <Results projectId={project.id} />
      </SettingGroup>
      <Chats project={project} />
      <SettingGroup title="Changes">
        {changes.length ? (
          <Stack gap="xs" role="list" aria-label="Changes">
            {changes.map((change, index) => (
              <ChangeRow
                key={change.id}
                change={change}
                undo={
                  index === 0 && project.previous?.change === change.id && !change.undone
                    ? { pending: undo.isPending, run: () => undo.mutate() }
                    : undefined
                }
              />
            ))}
          </Stack>
        ) : (
          <EmptyState fill>No Changes</EmptyState>
        )}
      </SettingGroup>
    </Stack>
  );
}

/**
 * A project's detail view at /dream/projects/:projectId: its switches, brief, constraints, pending
 * proposals, results, chats and changes with Undo; Edit opens the project's editor. Once
 * `projects` load, an id none of them has says so.
 */
export function ProjectSheet({
  projectId,
  projects,
  profileLabel,
  onEdit,
  onClose,
}: {
  projectId?: string;
  projects?: Project[];
  profileLabel: (id: string) => string;
  onEdit: (project: Project) => void;
  onClose: () => void;
}) {
  const id = useId();
  const phone = usePhone();
  const found = projects?.find((entry) => entry.id === projectId);
  const missing = Boolean(projectId && projects && !found);
  const shown = useLastWhileClosing<Project | "missing">(missing ? "missing" : found);
  return (
    <Modal
      id={id}
      opened={Boolean(found) || missing}
      onClose={closeWhenTop(id, onClose)}
      title={
        shown === "missing" || !shown ? (
          "Project"
        ) : (
          <NameWithFlags
            name={shown.name}
            flags={
              // The dialog keeps the project's name; its Status group states the same flags.
              (shown.paused || shown.favoured) && (
                <span aria-hidden>
                  <ProjectFlags project={shown} />
                </span>
              )
            }
          />
        )
      }
      size="lg"
      fullScreen={phone}
    >
      <Stack gap="lg">
        {shown === "missing" ? (
          <EmptyState fill>That project no longer exists.</EmptyState>
        ) : (
          shown && (
            <ProjectDetail project={shown} projects={projects || []} profileLabel={profileLabel} />
          )
        )}
        <DialogFooter
          secondary={
            shown && shown !== "missing" ? [{ label: "Edit", onClick: () => onEdit(shown) }] : []
          }
        >
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </Stack>
    </Modal>
  );
}
