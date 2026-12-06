import { Badge, Menu } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { icons } from "../../ui/icons";
import { ChosenMark } from "../../ui/NameWithFlags";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { useCivitaiLink } from "../civitai/useCivitaiLink";
import { useRateLora } from "../generation/composer/loraActions";
import { useLoraRatings, useModelLoras } from "../generation/composer/loraData";
import { familyLabel, useProfiles } from "../generation/composer/models";
import { type LibraryEntry, dataOf, textOf, useAllEntries, useDrafts, wordsOf } from "./entries";
import { loraSpec } from "./LoraFields";
import { LoraTestDialog } from "./LoraTestDialog";
import { RecordSection, Secondary, UncensoredFlag, versionColumn } from "./RecordSection";
import { type Row, useRecords, withDrafts } from "./useRecords";

const ratings = [
  { icon: icons.like, label: "Like", value: "like" },
  { icon: icons.dislike, label: "Dislike", value: "dislike" },
] as const;

/**
 * Library › LoRAs: the catalogue of Radiance's adapters, with those the ready image model offers
 * that have no entry yet. Each can be tested, rated and edited.
 */
export function LorasSection({ heading }: { heading: ReactNode }) {
  const civitai = useCivitaiLink();
  const catalogue = useAllEntries("loras");
  const drafts = useDrafts("loras", true);
  const { profiles } = useProfiles();
  // Radiance lists adapters per model; the first ready local image model stands for them all.
  const model = profiles.find(
    (profile) => profile.kind === "image" && !profile.cloud && profile.group === "Ready",
  )?.id;
  const offered = useModelLoras(model);
  const ratingOf = useLoraRatings();
  const rate = useRateLora();
  const [testing, setTesting] = useState<LibraryEntry | null>(null);
  const saved = new Set(catalogue.items.map(({ id }) => id));
  const available = new Set(offered.ids.map(({ id }) => id));
  const rows: Row[] = [
    ...withDrafts(catalogue.items, drafts),
    ...offered.ids
      .filter(({ id }) => !saved.has(id) && !drafts.some(({ entry }) => entry.id === id))
      .map(({ id }) => ({
        entry: {
          data: {},
          description: "",
          id,
          kind: "loras",
          name: id,
          uncensored: false,
          version: 0,
        },
        saved: false,
      })),
  ];
  const familyOf = (row: Row) => {
    const data = dataOf(row.entry);
    const family = textOf(data.family) || textOf(data.base);
    return family ? familyLabel(family) : undefined;
  };
  const statusOf = (row: Row) =>
    !model ? undefined : available.has(row.entry.id) ? "Available" : "Not Offered";
  const ratingLabel = (row: Row) =>
    ratings.find(({ value }) => value === ratingOf.get(row.entry.id))?.label;
  const records = useRecords(loraSpec, { canEdit: true, duplicate: false, ids: [...saved] });
  return (
    <>
      <RecordSection
        heading={heading}
        label="LoRAs"
        noun="LoRA"
        rows={rows}
        loading={catalogue.isPending}
        error={catalogue.error}
        filters={{
          Family: (row) => familyOf(row) ?? "Unclassified",
          Rating: (row) => ratingLabel(row) ?? "Unrated",
          Status: (row) => statusOf(row),
        }}
        flags={(row) => (
          <>
            {dataOf(row.entry).hidden === true && <Badge color="gray">Hidden</Badge>}
            {row.entry.uncensored && <UncensoredFlag />}
          </>
        )}
        detail={(row) => (row.entry.name !== row.entry.id ? row.entry.id : undefined)}
        searchText={(row) => [
          familyOf(row),
          ...wordsOf(dataOf(row.entry).triggers),
          ...wordsOf(dataOf(row.entry).tags),
        ]}
        initialSort={{ key: "family", descending: false }}
        columns={[
          {
            key: "family",
            header: "Family",
            before: true,
            sortValue: familyOf,
            cell: (row) => <Secondary>{familyOf(row) ?? "Unclassified"}</Secondary>,
          },
          {
            key: "rating",
            header: "Rating",
            sortValue: ratingLabel,
            cell: (row) => <Secondary>{ratingLabel(row)}</Secondary>,
          },
          {
            key: "status",
            header: "Status",
            sortValue: statusOf,
            cell: (row) => <Secondary>{statusOf(row)}</Secondary>,
          },
          versionColumn,
        ]}
        actions={
          civitai.available && (
            <ToolbarAction
              label="Civitai"
              icon={icons.browse}
              variant="default"
              onClick={() => civitai.open("models", ["lora"])}
            />
          )
        }
        onOpen={records.open}
        menu={(row) =>
          records.menu(
            row,
            <>
              <Menu.Item
                leftSection={<icons.compare size={16} />}
                onClick={() => setTesting(row.entry)}
              >
                Test…
              </Menu.Item>
              {ratings.map(({ icon: Icon, label, value }) => {
                const chosen = ratingOf.get(row.entry.id) === value;
                return (
                  <Menu.Item
                    key={value}
                    leftSection={<Icon size={16} />}
                    rightSection={<ChosenMark chosen={chosen} />}
                    onClick={() =>
                      rate.mutate({ name: row.entry.id, rating: chosen ? null : value })
                    }
                  >
                    {label}
                  </Menu.Item>
                );
              })}
              {textOf(dataOf(row.entry).source) && (
                <Menu.Item
                  leftSection={<icons.external size={16} />}
                  component="a"
                  href={textOf(dataOf(row.entry).source)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open Source Page
                </Menu.Item>
              )}
            </>,
          )
        }
      />
      {records.dialogs}
      {testing && (
        <LoraTestDialog
          name={testing.id}
          prompt={wordsOf(dataOf(testing).triggers).join(", ") || testing.name}
          close={() => setTesting(null)}
        />
      )}
    </>
  );
}
