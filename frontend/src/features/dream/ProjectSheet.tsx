import { Alert, Button, Stack, Text } from "@mantine/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { dreamViews } from "studio-web/dream";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { ProjectAnimation } from "./ProjectAnimation";
import { ConstraintBadges, ProjectFlags, ProjectStatsLine, ProjectSwitch } from "./ProjectCard";
import { ProjectChanges } from "./ProjectChanges";
import { type DreamProject, briefFields, constraintBadges } from "./ProjectFields";
import { ProposalList } from "./ProjectInbox";
import { ProjectPerson } from "./ProjectPerson";
import { ResultGrid } from "./ResultGrid";
import { resultsOf } from "./results";

/** The project's results, newest first, a page at a time. */
function Results({ project }: { project: DreamProject }) {
  const results = useInfiniteQuery(dreamViews.results(project.id));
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
  const list = resultsOf(results.data.pages.flatMap((page) => page.cards ?? []));
  if (!list.length) return <EmptyState fill>No results.</EmptyState>;
  return <ResultGrid results={list} label={`${project.name} Results`} paging={results} />;
}

function ProjectDetail({
  project,
  projects,
  modelName,
}: {
  project: DreamProject;
  projects: DreamProject[];
  modelName: (id: string) => string;
}) {
  const proposals = (useQuery(dreamViews.inbox()).data?.proposals ?? []).filter(
    (proposal) => proposal.projectId === project.id,
  );
  const brief = briefFields.filter(([key]) => project.brief[key]);
  const favourites = project.brief.loras ?? [];
  return (
    <Stack gap="lg">
      <ProjectStatsLine project={project} />
      <SettingGroup title="Status">
        <SettingRow label="Enabled" description="Dream generates image series for this project.">
          <ProjectSwitch project={project} field="enabled" label="Enabled" />
        </SettingRow>
        <SettingRow
          label="Higher Priority"
          description="Gives this project twice as many Dream turns."
        >
          <ProjectSwitch project={project} field="favoured" label="Higher Priority" />
        </SettingRow>
        <SettingRow
          label="Contribute to Taste"
          description="Let future verdicts teach your account-wide Taste. The project keeps its ratings either way."
        >
          <ProjectSwitch project={project} field="localTaste" label="Contribute to Taste" />
        </SettingRow>
      </SettingGroup>
      <ProjectAnimation theme={project.animationTheme} />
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
          {favourites.length > 0 && (
            <Text size="sm">
              <Text span c="dimmed" size="sm">
                Favourite LoRAs:{" "}
              </Text>
              {favourites.join(", ")}
            </Text>
          )}
          {!brief.length && !favourites.length && <EmptyState inline>No brief yet.</EmptyState>}
        </Stack>
      </SettingGroup>
      <ProjectPerson person={project.person} />
      <SettingGroup title="Generation Limits">
        {constraintBadges(project.constraints, modelName).length ? (
          <ConstraintBadges project={project} modelName={modelName} />
        ) : (
          <EmptyState inline>No limits set.</EmptyState>
        )}
      </SettingGroup>
      {proposals.length > 0 && (
        <SettingGroup title={`Proposals (${proposals.length})`}>
          <ProposalList proposals={proposals} projects={projects} />
        </SettingGroup>
      )}
      <SettingGroup title="Results">
        <Results project={project} />
      </SettingGroup>
      <ProjectChanges project={project} />
    </Stack>
  );
}

/**
 * A project's sheet at /dream/projects/:projectId: its switches, brief, pinned person, limits,
 * pending proposals, results and changes with Undo; Edit opens the project's editor. An id with no
 * project, or a deleted one, says so.
 */
export function ProjectSheet({
  projectId,
  projects,
  modelName,
  onEdit,
  onClose,
}: {
  projectId?: number;
  projects: DreamProject[];
  modelName: (id: string) => string;
  onEdit: (project: DreamProject) => void;
  onClose: () => void;
}) {
  const id = useId();
  const query = useQuery({ ...dreamViews.project(projectId ?? 0), enabled: Boolean(projectId) });
  const found = query.data && !query.data.archived ? query.data : undefined;
  const missing = Boolean(projectId && (query.isError || query.data?.archived));
  const shown = useLastWhileClosing<DreamProject | "missing" | "loading">(
    found ?? (missing ? "missing" : projectId ? "loading" : undefined),
  );
  const project = typeof shown === "object" ? shown : undefined;
  return (
    <PhoneModal
      id={id}
      opened={Boolean(projectId)}
      onClose={closeWhenTop(id, onClose)}
      title={
        project ? (
          <NameWithFlags
            name={project.name}
            flags={
              // The Status group states the same flags.
              (!project.enabled || project.favoured) && (
                <span aria-hidden>
                  <ProjectFlags project={project} />
                </span>
              )
            }
          />
        ) : (
          "Project"
        )
      }
      size="lg"
    >
      <Stack gap="lg">
        {shown === "missing" ? (
          <EmptyState fill>That project no longer exists.</EmptyState>
        ) : project ? (
          <ProjectDetail project={project} projects={projects} modelName={modelName} />
        ) : (
          <LoadingState label="Loading Project" />
        )}
        <DialogFooter
          secondary={project ? [{ label: "Edit", onClick: () => onEdit(project) }] : []}
        >
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
