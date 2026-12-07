import { Alert, Button, Menu, Stack, Text } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { compareNames } from "../../ui/compareNames";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { plural } from "../../ui/plural";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SelectionBar } from "../../ui/SelectionBar";
import { SelectToggle } from "../../ui/SelectToggle";
import { TableRecord } from "../../ui/TableRecord";
import { useListFilters } from "../../ui/useListFilters";
import { usePhone } from "../../ui/usePhone";
import { NameDialog } from "../gallery/NameDialog";
import { draftFor, emptyDraft, setDraft } from "../generation/composer/draft";
import { useFamilyLabel } from "../generation/composer/models";
import {
  type Preset,
  loadPreset,
  presetData,
  presetParts,
  replaceMessage,
  usePresetChanges,
  usePresets,
} from "../generation/composer/presetData";
import { useOpenComposer } from "../generation/openComposer";
import { useModelNames } from "./useModelNames";

const kindLabels = { image: "Image", video: "Video" };
/** What a draft holds, to tell whether loading a preset would replace unsaved work. */
const contents = (draft: ReturnType<typeof draftFor>) =>
  JSON.stringify(presetData(draft, undefined, draft.model));

/**
 * Library › Presets: the account's presets with what each holds. Opening one loads it into the
 * composer, where saving updates it; Rename and Delete act here.
 */
export function PresetsSection({ heading }: { heading: ReactNode }) {
  const familyLabel = useFamilyLabel();
  const phone = usePhone();
  const presets = usePresets(true);
  const { put, remove } = usePresetChanges();
  const openComposer = useOpenComposer();
  const modelName = useModelNames();
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<Preset | null>(null);
  const [replacing, setReplacing] = useState<Preset | null>(null);
  const [deleting, setDeleting] = useState<Preset[] | null>(null);
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const [failed, setFailed] = useState(0);
  const selected = presets.records.filter(({ id }) => selection?.has(id));
  const kindOf = (preset: Preset) => kindLabels[preset.kind];
  // The model it loads where it holds the settings, else the family its LoRAs were chosen for.
  const modelOf = (preset: Preset) => {
    const { family, model } = preset.data;
    if ((!preset.parts || preset.parts.includes("settings")) && typeof model === "string" && model)
      return modelName(model);
    return typeof family === "string" && family ? familyLabel(family) : undefined;
  };
  const edit = (preset: Preset) => {
    setDraft(loadPreset(preset, draftFor(preset.kind)));
    openComposer(preset.kind);
  };
  const open = (preset: Preset) => {
    const target = draftFor(preset.kind);
    const now = contents(target);
    const replaces =
      now !== contents(emptyDraft(preset.kind)) && now !== contents(loadPreset(preset, target));
    if (replaces) setReplacing(preset);
    else edit(preset);
  };
  const removeAll = async (list: Preset[]) => {
    const results = await Promise.allSettled(list.map((preset) => remove.mutateAsync(preset)));
    const left = list.filter((_, index) => results[index]!.status === "rejected");
    setFailed(left.length);
    if (selection) setSelection(left.length ? new Set(left.map(({ id }) => id)) : null);
    if (!left.length) setDeleting(null);
  };
  const { rows, toolbar } = useListFilters(presets.records, {
    Holds: (preset) =>
      presetParts
        .filter(({ value }) => !preset.parts || preset.parts.includes(value))
        .map(({ label }) => label),
    Model: (preset) => modelOf(preset) ?? "No Model",
    Type: kindOf,
  });
  const secondary = { size: phone ? "xs" : "sm", c: phone ? "dimmed" : undefined } as const;
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Presets"
          query={query}
          onQueryChange={setQuery}
          {...toolbar}
          actions={
            <SelectToggle
              selecting={selection !== null}
              disabled={!selection && !presets.records.length}
              onClick={() => setSelection(selection ? null : new Set())}
            />
          }
        />
      </SectionHeader>
      {selection && (
        <SelectionBar label="Preset Selection" count={selected.length} busy={remove.isPending}>
          <ToolbarAction
            label="Delete"
            icon={icons.delete}
            color="red"
            variant="subtle"
            disabled={!selected.length || remove.isPending}
            onClick={() => {
              setFailed(0);
              setDeleting(selected);
            }}
          />
        </SelectionBar>
      )}
      {presets.error ? (
        <Alert color="red">{presets.error.message}</Alert>
      ) : (
        <DataTable
          label="Presets"
          rows={[...rows].sort((a, b) => compareNames(a.name, b.name))}
          rowKey={(preset) => preset.id}
          rowName={(preset) => preset.name}
          loading={presets.isPending && "Loading Presets"}
          query={query}
          searchText={(preset) => [preset.name, kindOf(preset), modelOf(preset), preset.detail]}
          initialSort={{ key: "type", descending: false }}
          empty={
            <EmptyState
              action={
                <Button variant="default" onClick={() => openComposer("image")}>
                  Open Composer
                </Button>
              }
            >
              No presets. Save one from the composer’s Presets.
            </EmptyState>
          }
          selection={
            selection
              ? {
                  selected: selection,
                  disabled: remove.isPending,
                  onChange: (ids, checked) =>
                    setSelection((previous) => {
                      const next = new Set(previous);
                      for (const id of ids) {
                        if (checked) next.add(id);
                        else next.delete(id);
                      }
                      return next;
                    }),
                }
              : undefined
          }
          columns={[
            {
              key: "type",
              header: "Type",
              sortValue: kindOf,
              cell: (preset) => <Text {...secondary}>{kindOf(preset)}</Text>,
            },
            {
              key: "name",
              header: "Name",
              main: true,
              sortValue: (preset) => preset.name,
              cell: (preset) => (
                <TableRecord
                  name={preset.name}
                  openLabel={`Edit ${preset.name} in Composer`}
                  onOpen={selection ? undefined : () => open(preset)}
                />
              ),
            },
            {
              key: "model",
              header: "Model",
              sortValue: modelOf,
              cell: (preset) => (
                <Text {...secondary} style={{ whiteSpace: "nowrap" }}>
                  {modelOf(preset)}
                </Text>
              ),
            },
            {
              key: "holds",
              header: "Holds",
              wrap: true,
              sortValue: (preset) => preset.detail,
              cell: (preset) => (
                <Text size={phone ? "xs" : "sm"} c="dimmed">
                  {preset.detail}
                </Text>
              ),
            },
          ]}
          rowActions={
            selection
              ? undefined
              : (preset) => (
                  <>
                    <Menu.Item leftSection={<icons.edit size={16} />} onClick={() => open(preset)}>
                      Edit in Composer
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<icons.rename size={16} />}
                      onClick={() => setRenaming(preset)}
                    >
                      Rename…
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Item
                      color="red"
                      leftSection={<icons.delete size={16} />}
                      onClick={() => {
                        setFailed(0);
                        setDeleting([preset]);
                      }}
                    >
                      Delete
                    </Menu.Item>
                  </>
                )
          }
        />
      )}
      <NameDialog
        key={renaming?.id ?? ""}
        opened={renaming !== null}
        title="Rename Preset"
        noun="preset"
        initial={renaming?.name ?? ""}
        pending={put.isPending}
        error={put.error?.message}
        taken={(name) =>
          presets.records.some(
            (each) =>
              each.id !== renaming?.id &&
              each.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
          )
        }
        onSave={(name) =>
          renaming && put.mutate({ ...renaming, name }, { onSuccess: () => setRenaming(null) })
        }
        onClose={() => {
          setRenaming(null);
          put.reset();
        }}
      />
      <ConfirmDialog
        opened={Boolean(replacing)}
        title="Load Preset"
        action="Replace"
        pending={false}
        onConfirm={() => {
          if (replacing) edit(replacing);
          setReplacing(null);
        }}
        onClose={() => setReplacing(null)}
      >
        {replacing && replaceMessage(replacing)}
      </ConfirmDialog>
      <ConfirmDialog
        opened={Boolean(deleting)}
        title={deleting && deleting.length !== 1 ? "Delete Presets" : "Delete Preset"}
        action="Delete"
        pending={remove.isPending}
        error={failed ? `Couldn't delete ${plural(failed, "preset")}.` : undefined}
        disabled={!deleting?.length}
        onConfirm={() => deleting && void removeAll(deleting)}
        onClose={() => setDeleting(null)}
      >
        {deleting?.length === 1
          ? `Delete ${deleting[0]!.name}? Drafts made from it stay as they are.`
          : `Delete ${plural(deleting?.length ?? 0, "preset")}? Drafts made from them stay as they are.`}
      </ConfirmDialog>
    </Stack>
  );
}
