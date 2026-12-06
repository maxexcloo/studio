import { Alert, Stack, getDefaultZIndex } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { api, dreamKeys, dreamQueries } from "studio-web";
import { dreamViews } from "studio-web/dream";

import { compareNames } from "../../ui/compareNames";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { StackedPhoneModal } from "../../ui/StackedPhoneModal";
import { type SheetTyping, TextEntrySheet } from "../../ui/TextEntrySheet";
import { usePhone } from "../../ui/usePhone";
import { modelName as readableModel, useProfiles } from "../generation/composer/models";
import { ProjectCard } from "./ProjectCard";
import {
  type DreamProject,
  blankProject,
  inputOf,
  projectParams,
  useSaveProject,
} from "./ProjectFields";
import { ProjectForm } from "./ProjectForm";
import { ProjectInbox } from "./ProjectInbox";
import { ProjectSheet } from "./ProjectSheet";

/** New Project, or Edit Project for one project. */
function ProjectEditor({
  project,
  onClose,
  typing,
}: {
  project?: DreamProject;
  onClose: () => void;
  typing?: SheetTyping;
}) {
  const save = useSaveProject(project?.id);
  return (
    <ProjectForm
      initial={project ? inputOf(project) : blankProject}
      action={project ? "Save" : "Create"}
      typing={typing}
      pending={save.isPending}
      error={save.error?.message}
      onSubmit={(input) => save.mutate(input, { onSuccess: onClose })}
      onClose={project ? onClose : undefined}
    />
  );
}

/**
 * Dream › Projects: the projects by name, each showing what is new since the last visit, then the
 * Inbox. `projectId` opens that project's sheet; `creating` opens New Project.
 */
export function DreamProjects({
  projectId,
  creating,
  onCloseCreate,
}: {
  projectId?: number;
  creating: boolean;
  onCloseCreate: () => void;
}) {
  const client = useQueryClient();
  const phone = usePhone();
  const navigate = useNavigate();
  const location = useLocation();
  const projects = useQuery(dreamViews.projects());
  const inbox = useQuery(dreamViews.inbox());
  const since = useQuery(dreamQueries.state()).data?.lastVisit ?? null;
  const { profiles } = useProfiles();
  const modelName = (id: string) =>
    profiles.find((profile) => profile.id === id)?.name ?? readableModel(id);
  const [editing, setEditing] = useState<DreamProject>();
  const [deleting, setDeleting] = useState<DreamProject | null>(null);
  const closeEditor = () => (editing ? setEditing(undefined) : onCloseCreate());
  const editorOpened = creating || editing !== undefined;
  const editorTitle = editing ? "Edit Project" : "New Project";
  const editor = (typing?: SheetTyping) =>
    editorOpened && (
      <ProjectEditor
        key={editing?.id ?? "new"}
        project={editing}
        onClose={closeEditor}
        typing={typing}
      />
    );
  const closeSheet = () =>
    location.state?.fromProjects ? navigate(-1) : navigate("/dream/projects", { replace: true });
  const deletion = useMutation({
    meta: { inlineError: true },
    mutationFn: (project: DreamProject) =>
      api.request("DELETE /api/plugins/dream/projects/{id}", { params: projectParams(project.id) }),
    onSuccess: (_answer, project) => {
      setDeleting(null);
      client.setQueryData<{ projects: DreamProject[] | null }>(dreamKeys.projects, (data) =>
        data?.projects ? { projects: data.projects.filter(({ id }) => id !== project.id) } : data,
      );
      if (project.id === projectId) closeSheet();
    },
  });
  const list = [...(projects.data?.projects ?? [])].sort((a, b) => compareNames(a.name, b.name));
  return (
    <>
      {projects.isPending ? (
        <LoadingState fill label="Loading Projects" />
      ) : projects.isError ? (
        <Alert color="red" title="Couldn't Load Projects">
          {projects.error.message}
        </Alert>
      ) : !list.length && inbox.isPending ? (
        <LoadingState fill label="Loading Suggestions" />
      ) : (
        <Stack gap="lg">
          {list.length > 0 ? (
            <Stack gap="sm">
              {list.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  since={since}
                  modelName={modelName}
                  onEdit={() => setEditing(project)}
                  onDelete={() => {
                    deletion.reset();
                    setDeleting(project);
                  }}
                />
              ))}
            </Stack>
          ) : (
            <EmptyState>
              Create a project to steer Dream with a brief, a pinned person and generation limits.
            </EmptyState>
          )}
          <ProjectInbox projects={list} />
        </Stack>
      )}
      <ProjectSheet
        projectId={projectId}
        projects={list}
        modelName={modelName}
        onEdit={setEditing}
        onClose={closeSheet}
      />
      {phone ? (
        <TextEntrySheet opened={editorOpened} onClose={closeEditor} title={editorTitle}>
          {editor}
        </TextEntrySheet>
      ) : (
        <StackedPhoneModal opened={editorOpened} onClose={closeEditor} title={editorTitle}>
          {editor()}
        </StackedPhoneModal>
      )}
      <ConfirmDialog
        opened={deleting !== null}
        title="Delete Project"
        action="Delete"
        pending={deletion.isPending}
        error={deletion.error?.message}
        zIndex={getDefaultZIndex("overlay")}
        onConfirm={() => deleting && deletion.mutate(deleting)}
        onClose={() => setDeleting(null)}
      >
        {`Delete ${deleting?.name}? Its results stay in the gallery.`}
      </ConfirmDialog>
    </>
  );
}
