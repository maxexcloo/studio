import { Badge, Menu } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api } from "studio-web";
import { civitaiKeys } from "studio-web/civitai";

import { icons } from "../../ui/icons";
import { ChosenMark } from "../../ui/NameWithFlags";
import { ToolbarAction } from "../../ui/SectionToolbar";
import { useRemembered } from "../auth/useRemembered";
import { useCivitaiLink } from "../civitai/useCivitaiLink";
import { useRateLora } from "../generation/composer/loraActions";
import { useLoraRatings, useModelLoras } from "../generation/composer/loraData";
import { modelName, useProfiles, useFamilyLabel } from "../generation/composer/models";
import {
  type LibraryEntry,
  dataOf,
  numberOf,
  textOf,
  useAllEntries,
  useDrafts,
  wordsOf,
} from "./entries";
import { loraSpec } from "./LoraFields";
import { LoraTestDialog } from "./LoraTestDialog";
import { RecordSection, Secondary, UncensoredFlag, versionColumn } from "./RecordSection";
import { useInComposer } from "./useInComposer";
import { type Row, useRecords, withDrafts } from "./useRecords";

const ratings = [
  { icon: icons.like, label: "Like", value: "like" },
  { icon: icons.dislike, label: "Dislike", value: "dislike" },
] as const;

const views = [
  { label: "Installed", value: "installed" },
  { label: "Available", value: "available" },
  { label: "Outdated", value: "outdated" },
];

/**
 * Library › LoRAs: the catalogue joined with the LoRA files beside Radiance, installed files without
 * an entry as unsaved rows, and adapters Radiance offers from elsewhere. Installed (the default),
 * Available and Outdated views; each LoRA can be tested, rated and edited.
 */
export function LorasSection({ heading }: { heading: ReactNode }) {
  const familyLabel = useFamilyLabel();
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
  const [view, setView] = useRemembered("library-lora-view", "installed");
  const client = useQueryClient();
  const checking = useQuery({
    queryKey: civitaiKeys.checking,
    queryFn: () => false,
    initialData: false,
    staleTime: Infinity,
  }).data;
  const check = useMutation({
    mutationFn: () => api.request("POST /api/plugins/civitai/updates/check"),
    onSuccess: () => client.setQueryData(civitaiKeys.checking, true),
  });
  // Installed files without an entry arrive unsaved (version 0), keyed by adapter name.
  const entries = catalogue.items.filter(({ version }) => version > 0);
  const saved = new Set(entries.map(({ id }) => id));
  const listed = new Set(catalogue.items.map(({ id }) => id));
  const available = new Set(offered.ids.map(({ id }) => id));
  const unsaved = (entry: LibraryEntry): Row => ({ entry, saved: false });
  const all: Row[] = [
    ...withDrafts(entries, drafts),
    ...catalogue.items
      .filter(({ id, version }) => !version && !drafts.some(({ entry }) => entry.id === id))
      .map(unsaved),
    // Radiance also offers adapters Studio manages outside the LoRA folder.
    ...offered.ids
      .filter(({ id }) => !listed.has(id) && !drafts.some(({ entry }) => entry.id === id))
      .map(({ id }) => ({
        entry: {
          data: {},
          description: "",
          id,
          kind: "loras",
          name: modelName(id),
          uncensored: false,
          version: 0,
        },
        saved: false,
      })),
  ];
  // Radiance also loads adapters from outside the LoRA folder, which count as installed.
  const installed = (row: Row) => Boolean(row.entry.installed) || available.has(row.entry.id);
  const rows = all.filter((row) =>
    view === "outdated"
      ? row.entry.outdated
      : view === "available"
        ? !installed(row)
        : installed(row),
  );
  const familyOf = (row: Row) => {
    const data = dataOf(row.entry);
    const family = textOf(data.family) || textOf(data.base);
    return family ? familyLabel(family) : undefined;
  };
  const ratingLabel = (row: Row) =>
    ratings.find(({ value }) => value === ratingOf.get(row.entry.id))?.label;
  const inComposer = useInComposer();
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
        views={{ data: views, value: view, onChange: setView }}
        filters={{
          Family: (row) => familyOf(row) ?? "Unclassified",
          Rating: (row) => ratingLabel(row) ?? "Unrated",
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
          ...(view === "outdated"
            ? [
                {
                  key: "latest",
                  header: "Latest Version",
                  sortValue: (row: Row) => row.entry.latest?.name,
                  cell: (row: Row) => <Secondary>{row.entry.latest?.name}</Secondary>,
                },
              ]
            : []),
          versionColumn,
        ]}
        actions={
          civitai.available && (
            <>
              <ToolbarAction
                label="Check for Updates"
                icon={icons.refresh}
                variant="default"
                disabled={checking || check.isPending}
                onClick={() => check.mutate()}
              />
              <ToolbarAction
                label="Civitai"
                icon={icons.browse}
                variant="default"
                onClick={() => civitai.open("models", ["lora"])}
              />
            </>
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
            // Only a LoRA Radiance has can join a run.
            installed(row) && inComposer.lora(row.entry.id, numberOf(dataOf(row.entry).strength)),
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
