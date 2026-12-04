import { Alert, Button, Menu, Modal, Stack, Text, TextInput } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { loadPresetInput, presetParts } from "../../../../shared/generation-presets";
import { plural } from "../../../../shared/plural";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { DataTable, TableRecord, compareNames } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SelectionBar } from "../../ui/SelectionBar";
import { SelectToggle } from "../../ui/SelectToggle";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useListFilters } from "../../ui/useListFilters";
import { usePhone } from "../../ui/usePhone";
import {
  defaultProfile,
  draftForInput,
  initialInput,
  inputForProfile,
  useGeneration,
} from "../generation/GenerationProvider";
import { modelFamilyLabel } from "../generation/modelFamily";
import { useOpenComposer } from "../generation/openComposer";
import { generationInput, profileName } from "../generation/payload";
import { usePresets, useRenamePreset } from "../generation/PresetPicker";
import { type Preset, presetHolds, presetReplacesUnsaved } from "../generation/presets";
import { LibraryDate } from "./LibraryDate";

const kindLabels = { image: "Image", video: "Video" };
const kindOf = (preset: Preset) => kindLabels[preset.input.kind || "image"];

/**
 * Library › Presets: the account's presets with what each holds. Selecting a name loads it in Composer,
 * where Save Preset updates it; Rename and Delete act here.
 */
export function LibraryPresets({ heading }: { heading: ReactNode }) {
  const phone = usePhone();
  const presets = usePresets();
  const { deletion } = presets;
  const deleteFailures = deletion.data?.failed;
  const renamePreset = useRenamePreset();
  const { setDraft, draftForKind, profiles, models } = useGeneration();
  const openComposer = useOpenComposer();
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<Preset | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<Preset | "selected" | null>(null);
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const selected = presets.records.filter(({ id }) => selection?.has(id));
  const [replacing, setReplacing] = useState<Preset | null>(null);
  const renamed = useLastWhileClosing(renaming);
  const taken = presets.records.some(
    (preset) =>
      preset.id !== renamed?.id &&
      preset.title.toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
  );
  const rename = () => {
    if (!renaming || !name.trim() || taken || renamePreset.isPending) return;
    renamePreset.mutate(
      { id: renaming.id, title: name.trim() },
      { onSuccess: () => setRenaming(null) },
    );
  };
  const loading = (preset: Preset) => {
    const kind = preset.input.kind || "image";
    const previous = draftForKind(kind);
    const current = generationInput(
      previous.input,
      profiles.find((profile) => profile.id === previous.input.profileId),
      previous.references,
    );
    const preferred = defaultProfile(models.data, kind);
    const defaults = generationInput(
      preferred ? inputForProfile(initialInput, preferred) : { ...initialInput, kind },
      preferred,
      [],
    );
    const input = { ...initialInput, ...loadPresetInput(preset, current) };
    const selected = presets.records.find((record) => record.id === previous.presetId);
    return { kind, input, replaces: presetReplacesUnsaved(current, input, defaults, selected) };
  };
  const edit = (preset: Preset) => {
    const { kind, input } = loading(preset);
    setDraft(
      draftForInput(input, {
        presetId: preset.id,
        presetTitle: preset.title,
      }),
    );
    openComposer(kind);
  };
  const open = (preset: Preset) => {
    if (loading(preset).replaces) setReplacing(preset);
    else edit(preset);
  };
  // The model a preset loads, where it holds the settings; else the family its LoRAs were chosen for.
  const modelOf = (preset: Preset) => {
    const profile =
      (!preset.parts || preset.parts.includes("settings")) &&
      profiles.find((entry) => entry.id === preset.input.profileId);
    return profile
      ? profileName(profile)
      : preset.family
        ? modelFamilyLabel(preset.family)
        : undefined;
  };
  const { rows, toolbar } = useListFilters(presets.records, {
    Holds: (preset) =>
      presetParts.filter(({ value }) => !preset.parts || preset.parts.includes(value)),
    Model: (preset) => modelOf(preset) || "No Model",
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
              disabled={(!selection && !presets.records.length) || deletion.isPending}
              onClick={() => {
                deletion.reset();
                setSelection(selection ? null : new Set());
              }}
            />
          }
        />
      </SectionHeader>
      {selection && (
        <SelectionBar label="Preset Selection" count={selected.length} busy={deletion.isPending}>
          <ToolbarAction
            label="Delete"
            icon={icons.delete}
            color="red"
            variant="subtle"
            disabled={!selected.length || deletion.isPending}
            onClick={() => setDeleting("selected")}
          />
        </SelectionBar>
      )}
      {presets.error ? (
        <Alert color="red">{presets.error.message}</Alert>
      ) : (
        <DataTable
          label="Presets"
          // Sorted by name first, so the stable type sort leaves each type in name order.
          rows={rows.sort((a, b) => compareNames(a.title, b.title))}
          rowKey={(preset) => preset.id}
          rowName={(preset) => preset.title}
          loading={presets.isPending && "Loading Presets"}
          query={query}
          searchText={(preset) => [
            preset.title,
            kindOf(preset),
            modelOf(preset),
            presetHolds(preset),
          ]}
          initialSort={{ key: "type", descending: false }}
          empty={
            <EmptyState
              action={
                <Button variant="default" onClick={() => openComposer("image")}>
                  Open Composer
                </Button>
              }
            >
              No presets.
            </EmptyState>
          }
          selection={
            selection
              ? {
                  selected: selection,
                  disabled: deletion.isPending,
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
              sortValue: (preset) => preset.title,
              cell: (preset) => (
                <TableRecord
                  name={preset.title}
                  openLabel={`Edit ${preset.title} in Composer`}
                  onOpen={selection ? undefined : () => open(preset)}
                />
              ),
            },
            {
              key: "model",
              header: "Model",
              sortValue: modelOf,
              cell: (preset) =>
                modelOf(preset) && (
                  <Text {...secondary} style={{ whiteSpace: "nowrap" }}>
                    {modelOf(preset)}
                  </Text>
                ),
            },
            {
              key: "holds",
              header: "Holds",
              wrap: true,
              sortValue: presetHolds,
              cell: (preset) => (
                <Text size={phone ? "xs" : "sm"} c="dimmed">
                  {presetHolds(preset)}
                </Text>
              ),
            },
            {
              key: "saved",
              header: "Saved",
              sortValue: (preset) => preset.savedAt,
              cell: (preset) => <LibraryDate phone={phone} value={preset.savedAt} />,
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
                      onClick={() => {
                        renamePreset.reset();
                        setName(preset.title);
                        setRenaming(preset);
                      }}
                    >
                      Rename…
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Item
                      color="red"
                      leftSection={<icons.delete size={16} />}
                      onClick={() => setDeleting(preset)}
                    >
                      Delete
                    </Menu.Item>
                  </>
                )
          }
        />
      )}
      <Modal
        opened={!!renaming}
        onClose={() => {
          if (!renamePreset.isPending) setRenaming(null);
        }}
        title="Rename Preset"
      >
        <Stack gap="md">
          <TextInput
            aria-label="Name"
            data-autofocus
            value={name}
            disabled={renamePreset.isPending}
            error={taken ? "A preset has this name" : renamePreset.error?.message}
            onChange={(event) => {
              if (renamePreset.error) renamePreset.reset();
              setName(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) rename();
            }}
          />
          <DialogFooter pending={renamePreset.isPending} onCancel={() => setRenaming(null)}>
            <Button disabled={renamePreset.isPending || !name.trim() || taken} onClick={rename}>
              Save
            </Button>
          </DialogFooter>
        </Stack>
      </Modal>
      <ConfirmDialog
        opened={!!replacing}
        title="Load Preset"
        action="Replace"
        pending={false}
        onConfirm={() => {
          if (replacing) edit(replacing);
          setReplacing(null);
        }}
        onClose={() => setReplacing(null)}
      >
        Replace the draft's saved parts with {replacing?.title}? Other parts of a partial preset
        stay as they are.
      </ConfirmDialog>
      <ConfirmDialog
        opened={!!deleting}
        title={
          deleting === "selected" && selected.length !== 1 ? "Delete Presets" : "Delete Preset"
        }
        action="Delete"
        pending={deletion.isPending}
        error={
          deleteFailures?.length === 1
            ? deleteFailures[0].message
            : deleteFailures?.length
              ? `Couldn't delete ${plural(deleteFailures.length, "preset")}.`
              : undefined
        }
        disabled={deleting === "selected" && !selected.length}
        onConfirm={() => {
          if (!deleting) return;
          const batch = deleting === "selected";
          deletion.mutate(batch ? selected : [deleting], {
            onSuccess: ({ failed }) => {
              if (batch) setSelection(failed.length ? new Set(failed.map(({ id }) => id)) : null);
              if (!failed.length) setDeleting(null);
            },
          });
        }}
        onClose={() => {
          deletion.reset();
          setDeleting(null);
        }}
      >
        {deleting === "selected"
          ? `Delete ${plural(selected.length, "preset")}? Drafts made from them stay as they are.`
          : `Delete ${deleting?.title}? Drafts made from it stay as they are.`}
      </ConfirmDialog>
    </Stack>
  );
}
