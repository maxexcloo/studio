import { Badge, Menu, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { modelState, queries, useFamilyLabel } from "studio-web";

import { icons } from "../../ui/icons";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { usePhone } from "../../ui/usePhone";
import { useCivitaiLink } from "../civitai/useCivitaiLink";
import { DuplicatesDialog, useDuplicates } from "./DuplicatesDialog";
import { type LibraryEntry, dataOf, textOf, useAllEntries, useDrafts } from "./entries";
import { useGuideUsers } from "./GuidesSection";
import { GuideDialog } from "./ModelDialogs";
import { modelSpec } from "./ModelFields";
import { summary, useModelUse } from "./modelUse";
import { useRadianceActions } from "./RadianceActions";
import {
  RecordSection,
  Secondary,
  UncensoredFlag,
  updatedColumn,
  versionColumn,
} from "./RecordSection";
import { useInComposer } from "./useInComposer";
import { type Row, useRecords, withDrafts } from "./useRecords";

const kindLabels: Record<string, string> = { chat: "Chat", image: "Image", video: "Video" };
/** Library › Models: Studio's models with their Library records. */
export function ModelsSection({ heading }: { heading: ReactNode }) {
  const familyLabel = useFamilyLabel();
  const civitai = useCivitaiLink();
  const phone = usePhone();
  const radiance = useQuery(queries.models());
  const listed = radiance.data?.data ?? [];
  const control = useRadianceActions();
  const records = useAllEntries("models");
  const drafts = useDrafts("models", true);
  const { bindings } = useGuideUsers();
  const guides = useAllEntries("guides");
  const duplicates = useDuplicates("models", true);
  const use = useModelUse();
  const [merging, setMerging] = useState(false);
  const [guiding, setGuiding] = useState<string | null>(null);
  const models = new Map(listed.map((model) => [model.id, model]));
  const saved = new Set(records.items.map(({ id }) => id));
  // A Radiance model without a record shows as one to create, under Studio's name for it.
  const unsaved: LibraryEntry[] = listed.flatMap(({ capabilities: { kind }, id, name }) => {
    // Embedding and other models have no Library record.
    if (!(kind in kindLabels) || saved.has(id)) return [];
    const data = { defaults: {}, kind };
    return [
      {
        data,
        description: "",
        id,
        kind: "models",
        name,
        uncensored: false,
        version: 0,
      },
    ];
  });
  const rows: Row[] = [
    ...withDrafts(
      records.items,
      drafts.filter(({ entry }) => saved.has(entry.id) || models.has(entry.id)),
    ),
    ...unsaved
      .filter(({ id }) => !drafts.some(({ entry }) => entry.id === id))
      .map((entry) => ({ entry, saved: false })),
  ];
  const guideNames = new Map(guides.items.map(({ id, name }) => [id, name || id]));
  const bindingOf = (id: string) =>
    bindings.items.find((binding) => binding.id === id && !textOf(dataOf(binding).task));
  const guideOf = (row: Row) => guideNames.get(textOf(dataOf(bindingOf(row.entry.id)).guide));
  const statusOf = (row: Row) => {
    const model = models.get(row.entry.id);
    if (!model) return ["Not in Radiance", "gray"] as const;
    const [status, , color] = modelState(model.state);
    return [status, color] as const;
  };
  const kindOf = (row: Row) =>
    kindLabels[models.get(row.entry.id)?.capabilities.kind ?? textOf(dataOf(row.entry).kind)] ??
    "Image";
  const familyOf = (row: Row) => {
    const family = textOf(dataOf(row.entry).family);
    return family ? familyLabel(family) : undefined;
  };
  // Only image and video models have a composer.
  const outputOf = (id: string) => {
    const kind = models.get(id)?.capabilities.kind;
    return kind === "image" || kind === "video" ? kind : undefined;
  };
  const inComposer = useInComposer();
  const recordSet = useRecords(modelSpec, { canEdit: true, duplicate: false, ids: [...saved] });
  return (
    <>
      <RecordSection
        heading={heading}
        label="Models"
        noun="Model"
        rows={rows}
        loading={records.isPending || radiance.isPending}
        error={records.error || radiance.error}
        filters={{
          Family: familyOf,
          Guide: (row) => guideOf(row) ?? "No Guide",
          Status: (row) => statusOf(row)[0],
          Type: kindOf,
        }}
        flags={(row) => row.entry.uncensored && <UncensoredFlag />}
        // Phones keep the row to its name and one folded line; Copy ID is in the row menu.
        detail={(row) =>
          !phone && row.entry.name && row.entry.name !== row.entry.id ? row.entry.id : undefined
        }
        searchText={(row) => [kindOf(row), familyOf(row), guideOf(row)]}
        initialSort={{ key: "kind", descending: false }}
        columns={[
          {
            key: "kind",
            header: "Type",
            before: true,
            sortValue: kindOf,
            cell: (row) => <Secondary>{kindOf(row)}</Secondary>,
          },
          {
            key: "family",
            header: "Family",
            before: true,
            sortValue: familyOf,
            cell: (row) => <Secondary>{familyOf(row)}</Secondary>,
          },
          {
            key: "guide",
            header: "Guide",
            sortValue: guideOf,
            // Folded under the name on phones, where the guide needs its label.
            cell: (row) => (
              <Text size={phone ? "xs" : "sm"} c={guideOf(row) && !phone ? undefined : "dimmed"}>
                {phone
                  ? guideOf(row)
                    ? `Guide: ${guideOf(row)}`
                    : "No Guide"
                  : (guideOf(row) ?? "None")}
              </Text>
            ),
          },
          {
            key: "status",
            header: "Status",
            sortValue: (row) => statusOf(row)[0],
            cell: (row) => {
              const [label, color] = statusOf(row);
              return (
                <Badge color={color} miw="max-content">
                  {label}
                </Badge>
              );
            },
          },
          {
            key: "use",
            header: "Last 30 Days",
            sortValue: (row) => use.get(row.entry.id)?.runs ?? 0,
            cell: (row) => <Secondary>{summary(use.get(row.entry.id))}</Secondary>,
          },
          updatedColumn,
          versionColumn,
        ]}
        actions={
          <>
            {duplicates.length > 0 && (
              <ToolbarAction
                label="Duplicates"
                icon={icons.duplicate}
                variant="default"
                onClick={() => setMerging(true)}
              />
            )}
            <ToolbarAction
              label="Download All"
              icon={icons.download}
              variant="default"
              href="/api/plugins/library/export/models"
            />
            {civitai.available && (
              <ToolbarAction
                label="Civitai"
                icon={icons.browse}
                variant="default"
                onClick={() => civitai.open("models", ["model"])}
              />
            )}
          </>
        }
        onOpen={recordSet.open}
        menu={(row) => {
          const output = outputOf(row.entry.id);
          return recordSet.menu(
            row,
            models.has(row.entry.id) && (
              <>
                <Menu.Item
                  leftSection={<icons.guide size={16} />}
                  onClick={() => setGuiding(row.entry.id)}
                >
                  Guide…
                </Menu.Item>
                {control.menu(row.entry.id)}
              </>
            ),
            output && inComposer.model(output, row.entry.id),
          );
        }}
      />
      {recordSet.dialogs}
      {control.dialogs}
      {merging && <DuplicatesDialog kind="models" close={() => setMerging(false)} />}
      {guiding && (
        <GuideDialog model={guiding} binding={bindingOf(guiding)} close={() => setGuiding(null)} />
      )}
    </>
  );
}
