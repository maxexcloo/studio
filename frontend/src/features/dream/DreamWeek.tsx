import { Alert, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { dreamViews } from "studio-web/dream";
import type { DreamDigestRow } from "studio-web/types";

import { DataTable } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { SettingGroup } from "../../ui/SettingRows";
import { useModelName } from "../generation/composer/models";
import { dislikeReasonLabels } from "./cards";
import { ResultGrid } from "./ResultGrid";
import type { Result } from "./results";

const reasonLabels: Record<string, string> = { ...dislikeReasonLabels, skip: "No Reason" };
const kindLabels: Record<string, string> = { models: "Model", loras: "LoRA" };
const kept = (row: DreamDigestRow) =>
  `${Math.round((row.kept / (row.kept + row.passed)) * 100)}% (${row.kept} of ${row.kept + row.passed})`;
const list = (names: string[]) => names.join(", ");

/**
 * Dream › This Week: the last seven days of verdicts: the best kept results, the models and LoRAs
 * kept most often, why results were passed, and what Dream leans on next.
 */
export function DreamWeek() {
  const week = useQuery(dreamViews.week());
  const modelName = useModelName();
  if (week.isPending) return <LoadingState fill label="Loading This Week" />;
  if (week.isError)
    return (
      <Alert color="red" title="Couldn't Load This Week">
        {week.error.message}
      </Alert>
    );
  const { best, highlights, reasons, next } = week.data;
  if (!week.data.kept && !week.data.passed)
    return <EmptyState fill>No verdicts this week.</EmptyState>;
  const top: Result[] = (highlights ?? []).map((result) => ({
    key: `${result.cardId}:${result.mediaId}`,
    media: result.mediaId,
    kind: result.kind === "video" ? "video" : "image",
    title: modelName(result.model),
    at: week.data.from,
  }));
  const rows = Object.entries(best ?? {}).flatMap(([kind, group]) =>
    (group ?? []).map((row) => ({
      ...row,
      kind: kindLabels[kind] ?? kind,
      name: kind === "models" ? modelName(row.name) : row.name,
    })),
  );
  const leaning = [
    next.models?.length && `Models: ${list(next.models.map(modelName))}`,
    next.projects?.length && `Projects: ${list(next.projects)}`,
    `Explores ${Math.round(next.explore * 100)}% of new ideas`,
  ].filter(Boolean) as string[];
  return (
    <Stack gap="lg" pb="md">
      <Text size="sm" c="dimmed">
        {plural(week.data.kept, "result")} kept and {week.data.passed.toLocaleString()} passed in
        the last seven days.
      </Text>
      {top.length > 0 && (
        <SettingGroup title="Top Kept">
          <ResultGrid results={top} label="Top Kept" />
        </SettingGroup>
      )}
      <SettingGroup title="Worked Best">
        <DataTable
          label="Worked Best"
          compact
          rows={rows}
          rowKey={(row) => `${row.kind}:${row.name}`}
          rowName={(row) => row.name}
          empty="Too few verdicts yet."
          columns={[
            {
              key: "name",
              header: "Name",
              main: true,
              cell: (row) => (
                <Text size="sm" truncate>
                  {row.name}
                </Text>
              ),
            },
            { key: "kind", header: "Kind", cell: (row) => row.kind },
            { key: "kept", header: "Kept", cell: kept },
          ]}
        />
      </SettingGroup>
      {(reasons ?? []).length > 0 && (
        <SettingGroup title="Dislike Reasons">
          <Text size="sm">
            {list(
              reasons!.map(({ reason, count }) => `${reasonLabels[reason] ?? reason} (${count})`),
            )}
          </Text>
        </SettingGroup>
      )}
      <SettingGroup title="Next">
        {leaning.map((line) => (
          <Text key={line} size="sm">
            {line}
          </Text>
        ))}
      </SettingGroup>
    </Stack>
  );
}
