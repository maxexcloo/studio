import { Button, Group, Menu, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { ComposerInput } from "../../../../shared/generation-input";
import {
  type PresetPart,
  loadPresetInput,
  presetInput,
  presetParts,
} from "../../../../shared/generation-presets";
import type { ReferenceAsset } from "../../../../shared/media";
import { plural } from "../../../../shared/plural";
import type { Profile } from "../../../../shared/profiles";
import { api, failure } from "../../api";
import { ChipPopup } from "../../ui/ChipPopup";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { ChosenMark } from "../../ui/NameWithFlags";
import { useRemembered } from "../auth/useRemembered";
import { iconChipProps } from "./chip";
import { defaultProfile, initialInput, inputForProfile, useGeneration } from "./GenerationProvider";
import { generationInput } from "./payload";
import { SavedName, useNaming } from "./Picker";
import {
  type Preset,
  type PresetSelection,
  presetEdited,
  presetHolds,
  presetReplacesUnsaved,
  replaceMessage,
} from "./presets";

/** The account's saved presets, newest first. */
export const presetsQuery = queryOptions({
  queryKey: ["user-presets"],
  queryFn: () => api<{ presets: Preset[] }>("/api/user-presets"),
});
const json = (method: string, value: unknown) => ({ method, body: JSON.stringify(value) });
const writePreset = (method: string, id?: string, value?: Partial<Preset>) =>
  api<{ preset?: Preset }>(
    id ? `/api/user-presets/${encodeURIComponent(id)}` : "/api/user-presets",
    json(method, value ?? {}),
  );
const defaultParts: PresetPart[] = ["prompt", "negative", "settings", "size", "loras"];

function showPresetUndo(count: number, restore: () => void) {
  const notification = notifications.show({
    message: (
      <Group justify="space-between">
        <Text size="sm">{count === 1 ? "Preset deleted" : `${count} presets deleted`}</Text>
        <Button
          variant="subtle"
          onClick={() => {
            notifications.hide(notification);
            restore();
          }}
        >
          Undo
        </Button>
      </Group>
    ),
  });
}

function presetToRestore({ id: _id, savedAt: _savedAt, ...value }: Preset) {
  return value;
}

export function useDeletePresets() {
  const client = useQueryClient();
  const restore = useMutation({
    mutationFn: async (presets: Preset[]) => {
      let failures = 0;
      for (const preset of presets) {
        try {
          await writePreset("POST", undefined, presetToRestore(preset));
        } catch {
          failures++;
        }
      }
      if (failures) throw new Error(`Couldn't restore ${plural(failures, "preset")}.`);
    },
    onSettled: () => client.invalidateQueries({ queryKey: presetsQuery.queryKey }),
  });
  return useMutation({
    mutationFn: async (presets: Preset[]) => {
      const deleted: Preset[] = [];
      const failed: { id: string; message: string }[] = [];
      for (const preset of presets) {
        try {
          await writePreset("DELETE", preset.id);
          deleted.push(preset);
        } catch (error) {
          failed.push({
            id: preset.id,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { deleted, failed };
    },
    onSuccess: async ({ deleted }) => {
      const ids = new Set(deleted.map(({ id }) => id));
      client.setQueryData(
        presetsQuery.queryKey,
        (data) =>
          data && {
            presets: data.presets.filter(({ id }) => !ids.has(id)),
          },
      );
      if (deleted.length) showPresetUndo(deleted.length, () => restore.mutate(deleted));
      await client.invalidateQueries({ queryKey: presetsQuery.queryKey });
    },
  });
}

export function useRenamePreset() {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: ({ id, title }: Pick<Preset, "id" | "title">) =>
      writePreset("PATCH", id, { title }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: presetsQuery.queryKey });
    },
  });
}

/** The account's presets, named for the shared pickers, and their edits. Deleting offers Undo. */
export function usePresets(enabled = true, inlineError = false) {
  const client = useQueryClient();
  const presets = useQuery({ ...presetsQuery, enabled });
  const deletion = useDeletePresets();
  const change = useMutation({
    meta: { inlineError },
    mutationFn: ({
      id,
      method,
      value,
    }: {
      id?: string;
      method: "POST" | "PATCH";
      value?: Partial<Preset>;
    }) => writePreset(method, id, value),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: presetsQuery.queryKey });
    },
  });
  return {
    ...presets,
    deletion,
    records: (presets.data?.presets || []).map((preset) => ({ ...preset, name: preset.title })),
    save: (value: Omit<Preset, "id" | "savedAt">) =>
      change.mutateAsync({ method: "POST", value }).then(({ preset }) => preset!),
    rename: (preset: Preset, title: string) =>
      change.mutateAsync({ id: preset.id, method: "PATCH", value: { title } }),
    update: (preset: Preset, input: ComposerInput) =>
      change.mutateAsync({ id: preset.id, method: "PATCH", value: { input } }),
    remove: (preset: Preset) =>
      deletion.mutate([preset], {
        onSuccess: ({ failed }) => {
          if (failed.length) failure(failed[0].message);
        },
      }),
  };
}

/**
 * The Presets chip and its popup for any generation editor: the preset's name, which loads, saves
 * and renames presets, with what a new one saves in its menu. `onLoad` replaces that editor's
 * input and preset selection, then the popup closes.
 */
export function PresetPicker({
  input,
  references,
  profile,
  selection,
  onSelectionChange,
  onLoad,
}: {
  input: ComposerInput;
  references: ReferenceAsset[];
  profile?: Profile;
  selection: PresetSelection;
  onSelectionChange: (selection: PresetSelection) => void;
  onLoad: (input: ComposerInput, selection: PresetSelection) => void;
}) {
  const [opened, setOpened] = useState(false);
  const { draftForKind, models, profiles } = useGeneration();
  const preferred = defaultProfile(models.data, input.kind);
  const defaults = generationInput(
    preferred ? inputForProfile(initialInput, preferred) : { ...initialInput, kind: input.kind },
    preferred,
    [],
  );
  const presets = usePresets(opened);
  const naming = useNaming();
  const [parts, setParts] = useRemembered("preset-parts", defaultParts);
  // A preset of every part holds them all, as one saved before parts.
  const savedParts = parts.length < presetParts.length ? parts : undefined;
  const current = () => generationInput(input, profile, references);
  const records = presets.records.map((preset) => ({ ...preset, detail: presetHolds(preset) }));
  const selected = records.find((preset) => preset.id === selection.presetId);
  const loading = (preset: Preset) => {
    const kind = preset.input.kind || input.kind;
    const other = kind !== input.kind ? draftForKind(kind) : undefined;
    const targetProfile = other
      ? profiles.find((profile) => profile.id === other.input.profileId)
      : profile;
    const target = other
      ? generationInput(other.input, targetProfile, other.references)
      : current();
    const preferred = defaultProfile(models.data, kind);
    const baseline = other
      ? generationInput(
          preferred ? inputForProfile(initialInput, preferred) : { ...initialInput, kind },
          preferred,
          [],
        )
      : defaults;
    const saved = other ? records.find((record) => record.id === other.presetId) : selected;
    const loaded = { ...initialInput, ...loadPresetInput(preset, target) };
    return { input: loaded, replaces: presetReplacesUnsaved(target, loaded, baseline, saved) };
  };
  const edited = !!selected && presetEdited(selected, current());
  const prompted = !!input.prompt.trim();
  const canSave = (savedParts || presetParts.map((part) => part.value)).some((part) =>
    part === "prompt"
      ? prompted
      : part === "negative"
        ? !!input.negative.trim()
        : part === "references"
          ? !!(references.length || input.referenceAssets.length)
          : part === "loras"
            ? !!input.loras.length
            : true,
  );
  const select = (preset?: Preset) =>
    onSelectionChange({ presetId: preset?.id, presetTitle: preset?.title });
  return (
    <ChipPopup
      title="Presets"
      tooltip
      position="top-end"
      floating
      spacious
      opened={opened}
      onOpenedChange={setOpened}
      target={
        <Button
          {...iconChipProps}
          aria-label="Presets"
          aria-expanded={opened}
          onClick={() => setOpened(!opened)}
        >
          <icons.preset size={16} />
        </Button>
      }
      onClear={() => select()}
      clearDisabled={!selection.presetId}
      name={
        !presets.isPending && (
          <SavedName
            noun="Preset"
            naming={naming}
            records={records}
            current={selected}
            edited={edited}
            canSave={canSave && presets.isSuccess}
            replaces={(preset) => (loading(preset).replaces ? replaceMessage(preset) : undefined)}
            menu={
              <>
                <Menu.Label>New Presets Save</Menu.Label>
                {presetParts.map(({ value, label }) => {
                  const checked = parts.includes(value);
                  return (
                    <Menu.Item
                      key={value}
                      renderRoot={(props) => <button {...props} role="menuitemcheckbox" />}
                      closeMenuOnClick={false}
                      aria-checked={checked}
                      // A preset holds at least one part.
                      disabled={checked && parts.length === 1}
                      rightSection={<ChosenMark chosen={checked} />}
                      onClick={() =>
                        setParts(
                          checked
                            ? parts.filter((part) => part !== value)
                            : presetParts
                                .map((part) => part.value)
                                .filter((part) => part === value || parts.includes(part)),
                        )
                      }
                    >
                      {label}
                    </Menu.Item>
                  );
                })}
              </>
            }
            onLoad={(preset) => {
              onLoad(loading(preset).input, {
                presetId: preset.id,
                presetTitle: preset.title,
              });
              setOpened(false);
            }}
            onSave={(title) =>
              presets
                .save({
                  title,
                  input: presetInput(current(), savedParts),
                  parts: savedParts,
                  ...(profile?.family && (!savedParts || savedParts.includes("loras"))
                    ? { family: profile.family }
                    : {}),
                })
                .then(select)
            }
            onUpdate={(preset) => presets.update(preset, presetInput(current(), preset.parts))}
            onRename={(preset, title) =>
              presets.rename(preset, title).then(() => select({ ...preset, title }))
            }
            onDelete={(preset) => {
              presets.remove(preset);
              select();
            }}
          />
        )
      }
    >
      <Stack flex={1} justify="center">
        {presets.isPending ? (
          <LoadingState label="Loading Presets" fill />
        ) : presets.error ? (
          <Text c="red" size="sm" ta="center">
            {presets.error.message}
          </Text>
        ) : selected ? (
          <Text c="dimmed" size="sm" ta="center">
            {selected.detail}
          </Text>
        ) : (
          <EmptyState fill>
            {records.length ? "Choose a saved preset." : "No saved presets."}
          </EmptyState>
        )}
      </Stack>
    </ChipPopup>
  );
}
