import { Button, Group, Menu, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { memo, useState } from "react";
import { type Kind } from "studio-web";

import { iconSizes } from "../../../theme";
import { ChipPopup } from "../../../ui/ChipPopup";
import { EmptyState } from "../../../ui/EmptyState";
import { icons } from "../../../ui/icons";
import { LoadingState } from "../../../ui/LoadingState";
import { ChosenMark } from "../../../ui/NameWithFlags";
import { useRemembered } from "../../auth/useRemembered";
import { useUpscaleOptions } from "../../gallery/upscale";
import { iconChipProps } from "../chip";
import { SavedName, useNaming } from "../SavedName";
import {
  type Draft,
  draftFor,
  emptyDraft,
  getDraft,
  setDraft,
  setSettings,
  updateDraft,
  useDraft,
  valueOf,
} from "./draft";
import {
  type Preset,
  type PresetPart,
  defaultParts,
  loadPreset,
  presetData,
  presetParts,
  replaceMessage,
  usePresetChanges,
  usePresets,
} from "./presetData";
import { defaultProfile, useComposerProfile } from "./profile";
import { draftSize } from "./size";

/** A value as JSON with its keys sorted, so equal drafts compare equal however they were built. */
const stable = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );

/** The Presets chip: load, save, update, rename and delete the account's saved drafts. */
export const PresetsChip = memo(function PresetsChip({
  onKindChange: switchKind,
}: {
  onKindChange: (kind: Kind) => void;
}) {
  const [opened, setOpened] = useState(false);
  const { profile, profiles, work } = useComposerProfile();
  /** Everything a preset can hold, a draft following the default on that model, to compare drafts. */
  const contents = (each: Draft) =>
    stable(
      presetData(
        each,
        undefined,
        each.model || (defaultProfile(profiles, each.kind, work)?.id ?? ""),
      ),
    );
  // Closed, it renders only when the chosen preset changes, never as the prompt is typed.
  const chosen = useDraft((each) => each.preset);
  const draft = useDraft((each) => (opened ? each : null)) ?? getDraft();
  const presets = usePresets(opened);
  const { put, remove } = usePresetChanges();
  const naming = useNaming();
  const upscalers = useUpscaleOptions(opened && draft.kind === "image")?.engines?.length;
  const drafting = Boolean(draft.settings.upscaleAfter);
  const [parts, setParts] = useRemembered<PresetPart[]>("preset-parts", defaultParts);
  // A preset of every part holds them all.
  const savedParts = parts.length < presetParts.length ? parts : undefined;
  const model = profile?.id ?? draft.model;
  const current = presets.records.find((preset) => preset.id === chosen?.id);
  const dataFor = (held?: PresetPart[]) => presetData(draft, held, model, profile?.family);
  const edited = Boolean(current && stable(dataFor(current.parts)) !== stable(current.data));
  const canSave =
    Boolean(model) &&
    (savedParts ?? presetParts.map((part) => part.value)).some((part) =>
      part === "prompt"
        ? !!draft.prompt.trim()
        : part === "negative"
          ? !!draft.settings.negative_prompt
          : part === "references"
            ? draft.references.length > 0
            : part === "loras"
              ? draft.loras.length > 0
              : true,
    );
  /** Whether loading changes work that differs from its preset or a fresh draft. */
  const replaces = (preset: Preset) => {
    const target = draftFor(preset.kind);
    const selected = presets.records.find((each) => each.id === target.preset?.id);
    const baseline = selected
      ? loadPreset(selected, emptyDraft(preset.kind))
      : emptyDraft(preset.kind);
    const now = contents(target);
    return now !== contents(loadPreset(preset, target)) && now !== contents(baseline);
  };
  const select = (preset?: Pick<Preset, "id" | "name">) =>
    updateDraft({ preset: preset ? { id: preset.id, name: preset.name } : null });
  const save = (name: string, data = dataFor(savedParts)) =>
    put
      .mutateAsync({ data, id: `${model}-${Date.now().toString(36)}`, name, version: 0 })
      .then((saved) => select(saved));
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
          <icons.preset size={iconSizes.md} />
        </Button>
      }
      onClear={() => select()}
      clearDisabled={!chosen}
      name={
        !presets.isPending && (
          <SavedName
            noun="Preset"
            naming={naming}
            records={presets.records}
            current={current}
            edited={edited}
            canSave={canSave && presets.isSuccess}
            replaces={(preset) => (replaces(preset) ? replaceMessage(preset) : undefined)}
            menu={
              <>
                <Menu.Label>New Presets Save</Menu.Label>
                {presetParts.map(({ label, value }) => {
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
                {(upscalers || drafting) && (
                  <>
                    <Menu.Divider />
                    <Menu.Item
                      renderRoot={(props) => <button {...props} role="menuitemcheckbox" />}
                      closeMenuOnClick={false}
                      aria-checked={drafting}
                      rightSection={<ChosenMark chosen={drafting} />}
                      onClick={() =>
                        setSettings(
                          drafting
                            ? { upscaleAfter: undefined }
                            : {
                                size: draftSize(
                                  valueOf(draft.settings, profile, "size"),
                                  profile?.sizeMultiple,
                                  profile?.maxPixels,
                                ),
                                upscaleAfter: true,
                              },
                        )
                      }
                    >
                      Draft Then Upscale
                    </Menu.Item>
                  </>
                )}
              </>
            }
            onLoad={(preset) => {
              // A preset saved for the other output loads into that output's draft and shows it.
              setDraft(loadPreset(preset, draftFor(preset.kind)));
              if (preset.kind !== getDraft().kind) switchKind(preset.kind);
              setOpened(false);
            }}
            onSave={(name) => save(name)}
            onUpdate={(preset) => put.mutateAsync({ ...preset, data: dataFor(preset.parts) })}
            onRename={(preset, name) =>
              put.mutateAsync({ ...preset, name }).then(() => select({ id: preset.id, name }))
            }
            onDelete={(preset) => {
              remove.mutate(preset, {
                onSuccess: () => {
                  const id = notifications.show({
                    autoClose: 10000,
                    message: (
                      <Group justify="space-between" wrap="nowrap">
                        <Text size="sm">Preset deleted</Text>
                        <Button
                          data-composer-layer
                          size="compact-sm"
                          variant="subtle"
                          onClick={() => {
                            notifications.hide(id);
                            put.mutate({ ...preset, version: 0 });
                          }}
                        >
                          Undo
                        </Button>
                      </Group>
                    ),
                  });
                },
              });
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
        ) : current ? (
          <Text c="dimmed" size="sm" ta="center">
            {current.detail}
          </Text>
        ) : (
          <EmptyState fill>
            {presets.records.length ? "Choose a saved preset." : "No saved presets."}
          </EmptyState>
        )}
      </Stack>
    </ChipPopup>
  );
});
