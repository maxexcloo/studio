import { Button, Group, Stack, Text } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";
import { dreamViews } from "studio-web/dream";
import type { DreamProjectChange } from "studio-web/types";

import { formatDateTime } from "../../ui/dates";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup } from "../../ui/SettingRows";
import {
  type DreamProject,
  type DreamProjectInput,
  briefFields,
  inputOf,
  patchProject,
  projectParams,
} from "./ProjectFields";
import { wordDiff } from "./wordDiff";

const byNames: Record<string, string> = { chat: "Chat", dream: "Dream", you: "You" };
const fieldNames: Record<string, string> = {
  animationTheme: "Animation Theme",
  archived: "Deleted",
  brief: "Creative Brief",
  constraints: "Generation Limits",
  enabled: "Status",
  favoured: "Higher Priority",
  localTaste: "Contribute to Taste",
  name: "Name",
  person: "Pinned Person",
};

/** A text field's new words against its old, removed words struck. */
export function BriefDiff({
  label,
  before,
  after,
}: {
  label: string;
  before: string;
  after: string;
}) {
  return (
    <Text size="sm">
      <Text span c="dimmed" size="sm">
        {label}:{" "}
      </Text>
      {wordDiff(before, after).map((part, index) =>
        part.change === "removed" ? (
          <Text key={index} span size="sm" c="red" td="line-through">
            {part.text}
          </Text>
        ) : part.change === "added" ? (
          <Text key={index} span size="sm" c="green">
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </Text>
  );
}

/** The brief's text fields that differ between two versions, as word diffs. */
export function BriefDiffs({
  before,
  after,
}: {
  before: DreamProjectInput;
  after: DreamProjectInput;
}) {
  return briefFields
    .filter(([key]) => (before.brief[key] ?? "") !== (after.brief[key] ?? ""))
    .map(([key, label]) => (
      <BriefDiff
        key={key}
        label={label}
        before={before.brief[key] ?? ""}
        after={after.brief[key] ?? ""}
      />
    ));
}

function ChangeRow({
  change,
  after,
  undo,
}: {
  change: DreamProjectChange;
  after: DreamProjectInput;
  undo?: { pending: boolean; run: () => void };
}) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs" align="flex-start" role="listitem">
      <Stack gap={0} miw={0}>
        <Text size="sm">
          {[
            byNames[change.by] ?? change.by,
            (change.fields ?? []).map((field) => fieldNames[field] ?? field).join(", "),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <Text size="xs" c="dimmed">
          {[formatDateTime(change.at), change.why].filter(Boolean).join(" · ")}
        </Text>
        <BriefDiffs before={change.before} after={after} />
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

/** Who changed the project, when and why, newest first, with Undo on the latest. */
export function ProjectChanges({ project }: { project: DreamProject }) {
  const client = useQueryClient();
  const changes = useQuery(dreamViews.changes(project.id));
  const undo = useMutation({
    mutationFn: () =>
      api.request("POST /api/plugins/dream/projects/{id}/undo", {
        params: projectParams(project.id),
      }),
    onSuccess: (restored) => patchProject(client, restored),
  });
  const list = changes.data?.changes ?? [];
  return (
    <SettingGroup title="Changes">
      {changes.isPending ? (
        <LoadingState label="Loading Changes" />
      ) : changes.isError ? (
        <EmptyState fill>Couldn't load changes.</EmptyState>
      ) : list.length ? (
        <Stack gap="xs" role="list" aria-label="Changes">
          {list.map((change, index) => (
            <ChangeRow
              key={change.version}
              change={change}
              after={index ? list[index - 1]!.before : inputOf(project)}
              undo={
                index === 0 && change.undoable
                  ? { pending: undo.isPending, run: () => undo.mutate() }
                  : undefined
              }
            />
          ))}
        </Stack>
      ) : (
        <EmptyState fill>No changes.</EmptyState>
      )}
    </SettingGroup>
  );
}
