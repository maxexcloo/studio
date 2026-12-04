import { Alert, Button, Group, Pill, Stack, Switch, TagsInput, Text } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import {
  type TasteArea,
  type TasteAreaSetting,
  type TasteMarkKind,
  type TasteMarks,
  maxTasteGuidance,
  maxTastePhrase,
  maxTastePrefer,
  tasteAreas,
  tasteAreasOf,
  tasteLimits,
  tasteMarkKinds,
} from "../../../../shared/taste";
import { api, post } from "../../api";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { compareNames } from "../../ui/DataTable";
import { LoadingState } from "../../ui/LoadingState";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { PreviewList } from "../../ui/PreviewList";
import { SelectionList } from "../../ui/SelectionList";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { TextBox } from "../../ui/TextBox";
import { ChatChoices } from "../dream/ChatChoices";
import { ChatNotes } from "../dream/ChatNotes";
import { modelsQuery } from "../generation/GenerationProvider";
import { profileOptions } from "../generation/ProfilePicker";
import { preferencesQuery, useSavePreferences } from "../settings/accountPreferences";
import {
  type Taste,
  saveTasteCache,
  tasteQuery,
  useTasteChange,
  useTasteValueNames,
  withoutTasteMark,
} from "./queries";
import { TasteVariety } from "./TasteReflection";

import classes from "./TasteProfile.module.css";

const areaLabels: Record<TasteArea, string> = {
  dream: "Dream",
  suggestions: "Suggestions",
  writing: "Prompt Writing",
  chats: "Chats",
};
/** What each area's switch changes, in plain words; Exclusions apply whatever it says. */
const areaEffects: Record<TasteArea, string> = {
  dream: "Applies to ideas. Models, LoRAs and shapes follow your ratings either way.",
  suggestions: "Applies to ideas in the composer and viewer.",
  writing: "Applies to Improve Prompt and Animate. Improve Prompt also uses liked prompts.",
  chats: "Applies to prompts written in chats.",
};

const markLabels: Record<TasteMarkKind, string> = {
  words: "Word",
  models: "Model",
  loras: "LoRA",
  shapes: "Shape",
  tags: "Tag",
};
function TasteEditDialog({
  id,
  title,
  opened,
  onClose,
  children,
}: {
  id: string;
  title: string;
  opened: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <PhoneModal
      id={id}
      opened={opened}
      onClose={closeWhenTop(id, onClose)}
      title={title}
      classNames={{ content: classes.editDialog }}
    >
      {opened && children}
    </PhoneModal>
  );
}

/** A free-text dialog with Save for guidance and preferences. */
function TextDialog({
  id,
  title,
  label,
  description,
  initial,
  maxLength,
  onClose,
  save,
}: {
  id: string;
  title: string;
  label: string;
  description: string;
  initial: string | null;
  maxLength: number;
  onClose: () => void;
  save: (text: string) => Promise<unknown>;
}) {
  return (
    <TasteEditDialog id={id} title={title} opened={initial !== null} onClose={onClose}>
      {initial !== null && (
        <TextForm
          label={label}
          description={description}
          initial={initial}
          maxLength={maxLength}
          onClose={onClose}
          save={save}
        />
      )}
    </TasteEditDialog>
  );
}
function TextForm({
  label,
  description,
  initial,
  maxLength,
  onClose,
  save,
}: {
  label: string;
  description: string;
  initial: string;
  maxLength: number;
  onClose: () => void;
  save: (text: string) => Promise<unknown>;
}) {
  const [text, setText] = useState(initial);
  const saving = useMutation({
    meta: { inlineError: true },
    mutationFn: () => save(text.trim()),
    onSuccess: onClose,
  });
  return (
    <Stack>
      <TextBox
        aria-label={label}
        description={description}
        value={text}
        onChange={setText}
        autosize
        minRows={3}
        classNames={{ input: classes.editField }}
        maxLength={maxLength}
      />
      {saving.error && <Alert color="red">{saving.error.message}</Alert>}
      <DialogFooter pending={saving.isPending} onCancel={onClose}>
        <Button
          disabled={text.trim() === initial.trim() || saving.isPending}
          onClick={() => saving.mutate()}
        >
          Save
        </Button>
      </DialogFooter>
    </Stack>
  );
}

/** Each area's taste switch and guidance. */
function TasteEnabled() {
  const status = useQuery(preferencesQuery).data;
  const save = useSavePreferences();
  const saveGuidance = useSavePreferences(undefined, true);
  const [editing, setEditing] = useState<TasteArea | null>(null);
  const areas = tasteAreasOf(status?.preferences.tasteAreas);
  const changed = (area: TasteArea, setting: Partial<TasteAreaSetting>) => ({
    tasteAreas: { ...areas, [area]: { ...areas[area], ...setting } },
  });
  return (
    <SettingGroup title="Use My Taste In">
      {[...tasteAreas]
        .sort((a, b) => compareNames(areaLabels[a], areaLabels[b]))
        .map((area) => (
          <SettingRow key={area} label={areaLabels[area]} description={areaEffects[area]}>
            <Button
              size="compact-sm"
              variant="default"
              disabled={!status}
              aria-label={`Edit ${areaLabels[area]} Guidance`}
              onClick={() => setEditing(area)}
            >
              Guidance
            </Button>
            <Switch
              aria-label={`Use My Taste in ${areaLabels[area]}`}
              checked={areas[area].taste}
              disabled={!status}
              onChange={(event) =>
                save.mutate(changed(area, { taste: event.currentTarget.checked }))
              }
            />
          </SettingRow>
        ))}
      <TextDialog
        id="taste-guidance"
        title={editing ? `${areaLabels[editing]} Guidance` : ""}
        label="Guidance"
        description="Sent with this area's work whether or not it uses your taste, after your Exclusions."
        initial={editing && areas[editing].guidance}
        maxLength={maxTasteGuidance}
        onClose={() => setEditing(null)}
        save={(guidance) => saveGuidance.mutateAsync(changed(editing!, { guidance }))}
      />
    </SettingGroup>
  );
}

/** Values the person can remove directly. */
function OwnPills({
  hint,
  values,
  name,
  remove,
  pending,
}: {
  hint?: string;
  values: { key: string; label: string }[];
  name: string;
  remove: (key: string) => void;
  pending: boolean;
}) {
  return (
    <>
      {hint && (
        <Text span inherit display="block">
          {hint}
        </Text>
      )}
      {values.length ? (
        <PreviewList items={[...values].sort((a, b) => compareNames(a.label, b.label))} inline>
          {(shown) => (
            <Group component="span" gap={4} mt={4}>
              {shown.map(({ key, label }) => (
                <Pill
                  key={key}
                  withRemoveButton
                  onRemove={() => remove(key)}
                  // Pills inside an input hide their remove button from keyboards; these stand alone, so
                  // it is the only way to remove a value.
                  removeButtonProps={{
                    "aria-hidden": false,
                    tabIndex: 0,
                    "aria-label": `Remove ${label} from ${name}`,
                    disabled: pending,
                  }}
                >
                  {label}
                </Pill>
              ))}
            </Group>
          )}
        </PreviewList>
      ) : (
        !hint && "None"
      )}
    </>
  );
}

/**
 * Settings › Taste: where taste applies and the person's own preferences and exclusions.
 */
export function TasteProfile({ heading }: { heading: ReactNode }) {
  const client = useQueryClient();
  const taste = useQuery(tasteQuery);
  const [chatContext, setChatContext] = useState<"Chat Choices" | "Chat Notes">();
  const nameOf = useTasteValueNames();
  const models = useQuery(modelsQuery).data?.profiles ?? [];
  const change = useTasteChange();
  const dialogChange = useTasteChange(true);
  const [clearing, setClearing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [editingPrefer, setEditingPrefer] = useState(false);
  const [editingExclusions, setEditingExclusions] = useState(false);
  const [editingModels, setEditingModels] = useState<"favourites" | "less">();
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const editModels = (kind: "favourites" | "less") => {
    dialogChange.reset();
    setSelectedModels(own[kind]?.models ?? []);
    setEditingModels(kind);
  };
  const clear = useMutation({
    meta: { inlineError: true },
    mutationFn: () => api<Taste>("/api/taste", { method: "DELETE" }),
    onSuccess: (next) => {
      saveTasteCache(client, next);
      setClearing(false);
    },
  });
  // The words are forgotten even when the rebuild fails, so the profile reloads either way.
  const reset = useMutation({
    meta: { inlineError: true },
    mutationFn: () => post<Taste>("/api/taste/reset"),
    onSuccess: (next) => {
      saveTasteCache(client, next);
      setResetting(false);
    },
    onError: () => client.invalidateQueries({ queryKey: tasteQuery.queryKey }),
  });
  const data = taste.data;
  const own = data?.preferences ?? {};
  const exclusions = own.exclusions ?? [];
  const pills = (marks: TasteMarks | undefined) =>
    tasteMarkKinds.flatMap((kind) =>
      (marks?.[kind] ?? []).map((value) => ({
        key: `${kind}\n${value}`,
        kind,
        value,
        label: `${markLabels[kind]}: ${nameOf(kind, value) ?? value}`,
      })),
    );
  return (
    <Stack gap="lg">
      {heading}
      {taste.error && <Alert color="red">{taste.error.message}</Alert>}
      {taste.isPending && <LoadingState label="Loading Taste" />}
      <SettingGroup title="Chat Context">
        <SettingRow label="Chat Choices" description="Models and settings remembered in each chat.">
          <Button
            variant="default"
            size="compact-sm"
            aria-label="Manage Chat Choices"
            onClick={() => setChatContext("Chat Choices")}
          >
            Manage
          </Button>
        </SettingRow>
        <SettingRow label="Chat Notes" description="Notes from chats that Dream can use.">
          <Button
            variant="default"
            size="compact-sm"
            aria-label="Manage Chat Notes"
            onClick={() => setChatContext("Chat Notes")}
          >
            Manage
          </Button>
        </SettingRow>
      </SettingGroup>
      <TasteEnabled />
      <TasteVariety />
      {data && (
        <SettingGroup title="Your Rules">
          <SettingRow
            label="Exclusions"
            description={
              <OwnPills
                hint="Always leave these out."
                values={exclusions.map((value) => ({ key: value, label: value }))}
                name="Exclusions"
                pending={change.isPending}
                remove={(value) =>
                  change.mutate({
                    exclusions: exclusions.filter((entry) => entry !== value),
                  })
                }
              />
            }
          >
            <Button
              size="compact-sm"
              variant="default"
              aria-label="Edit Exclusions"
              onClick={() => setEditingExclusions(true)}
            >
              Edit
            </Button>
          </SettingRow>
          {(
            [
              ["favourites", "Favourites"],
              ["less", "Prefer Less"],
            ] as const
          ).map(([kind, label]) => {
            const values = pills(own[kind]);
            return (
              <SettingRow
                key={kind}
                label={label}
                description={
                  <OwnPills
                    values={values}
                    name={label}
                    pending={change.isPending}
                    remove={(key) => {
                      const mark = values.find((entry) => entry.key === key)!;
                      change.mutate({ [kind]: withoutTasteMark(own[kind], mark.kind, mark.value) });
                    }}
                  />
                }
              >
                <Button
                  size="compact-sm"
                  variant="default"
                  aria-label={`Edit ${label}`}
                  onClick={() => editModels(kind)}
                >
                  Edit
                </Button>
              </SettingRow>
            );
          })}
          <SettingRow
            label="Taste Notes"
            description={
              own.prefer ? (
                <Text span size="sm" c="text" style={{ whiteSpace: "pre-wrap" }}>
                  {own.prefer}
                </Text>
              ) : (
                "Describe what you want Studio to favour."
              )
            }
          >
            <Button
              size="compact-sm"
              variant="default"
              aria-label="Edit Taste Notes"
              onClick={() => setEditingPrefer(true)}
            >
              Edit
            </Button>
          </SettingRow>
        </SettingGroup>
      )}
      <SettingGroup danger>
        <SettingRow
          label="Reset Learnt Taste"
          description="Rebuild what Studio learnt from your ratings and keep your preferences."
        >
          <Button
            size="compact-sm"
            color="red"
            variant="light"
            disabled={!data}
            onClick={() => setResetting(true)}
          >
            Reset
          </Button>
        </SettingRow>
        <SettingRow
          label="Clear Taste Profile"
          description="Clear what Studio learnt and all your Taste preferences."
        >
          <Button
            size="compact-sm"
            color="red"
            variant="light"
            disabled={!data || (!data.signals && !Object.keys(data.preferences).length)}
            onClick={() => setClearing(true)}
          >
            Clear
          </Button>
        </SettingRow>
      </SettingGroup>
      <ChatChoices
        opened={chatContext === "Chat Choices"}
        onClose={() => setChatContext(undefined)}
      />
      <TasteEditDialog
        id="taste-chat-notes"
        title="Chat Notes"
        opened={chatContext === "Chat Notes"}
        onClose={() => setChatContext(undefined)}
      >
        <Stack>
          <ChatNotes />
          <DialogFooter>
            <Button onClick={() => setChatContext(undefined)}>Done</Button>
          </DialogFooter>
        </Stack>
      </TasteEditDialog>
      <TextDialog
        id="taste-preferences"
        title="Edit Taste Notes"
        label="Taste Notes"
        description="What you want, in your own words, for every area that uses your taste. Studio never learns over it."
        initial={editingPrefer ? (own.prefer ?? "") : null}
        maxLength={maxTastePrefer}
        onClose={() => setEditingPrefer(false)}
        save={(prefer) => dialogChange.mutateAsync({ prefer: prefer || null })}
      />
      <TasteEditDialog
        id="taste-exclusions"
        opened={editingExclusions}
        title="Exclusions"
        onClose={() => setEditingExclusions(false)}
      >
        <ExclusionsForm
          initial={exclusions}
          onClose={() => setEditingExclusions(false)}
          save={(next) => dialogChange.mutateAsync({ exclusions: next })}
        />
      </TasteEditDialog>
      <TasteEditDialog
        id="taste-model-preference"
        title={editingModels === "less" ? "Edit Prefer Less" : "Edit Favourites"}
        opened={Boolean(editingModels)}
        onClose={() => setEditingModels(undefined)}
      >
        <Stack>
          <SelectionList
            label="Models"
            groups={profileOptions(models)}
            value={selectedModels}
            onChange={setSelectedModels}
            searchable
            empty="No models available."
          />
          {dialogChange.error && <Alert color="red">{dialogChange.error.message}</Alert>}
          <DialogFooter onCancel={() => setEditingModels(undefined)}>
            <Button
              disabled={
                !editingModels ||
                dialogChange.isPending ||
                JSON.stringify(selectedModels) === JSON.stringify(own[editingModels]?.models ?? [])
              }
              onClick={() => {
                if (editingModels) {
                  const other = editingModels === "favourites" ? "less" : "favourites";
                  dialogChange.mutate(
                    {
                      [editingModels]: { ...own[editingModels], models: selectedModels },
                      [other]: {
                        ...own[other],
                        models: own[other]?.models?.filter((id) => !selectedModels.includes(id)),
                      },
                    },
                    {
                      onSuccess: () => setEditingModels(undefined),
                    },
                  );
                }
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </Stack>
      </TasteEditDialog>
      <ConfirmDialog
        opened={clearing}
        title="Clear Taste Profile"
        action="Clear"
        pending={clear.isPending}
        error={clear.error?.message}
        onConfirm={() => clear.mutate()}
        onClose={() => {
          setClearing(false);
          clear.reset();
        }}
      >
        Studio forgets what it learnt, your preferences, favourites and exclusions. Your gallery and
        likes stay.
      </ConfirmDialog>
      <ConfirmDialog
        opened={resetting}
        title="Reset Learnt Taste"
        action="Reset"
        pending={reset.isPending}
        error={reset.error?.message}
        onConfirm={() => reset.mutate()}
        onClose={() => {
          setResetting(false);
          reset.reset();
        }}
      >
        Studio forgets the note, likes, styles and leanings it learnt and learns them again from
        your likes, comparisons and other signals. Your preferences, favourites and exclusions stay.
      </ConfirmDialog>
    </Stack>
  );
}

function ExclusionsForm({
  initial,
  onClose,
  save,
}: {
  initial: string[];
  onClose: () => void;
  save: (exclusions: string[]) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(initial);
  const saving = useMutation({
    meta: { inlineError: true },
    mutationFn: () => save(draft),
    onSuccess: onClose,
  });
  return (
    <Stack>
      <TagsInput
        aria-label="Exclusions"
        description="Add a subject, prop or setting and press Enter. For example, smoking or laundry rooms."
        classNames={{ input: classes.editField }}
        value={draft}
        onChange={setDraft}
        maxTags={tasteLimits.exclusions}
        maxLength={maxTastePhrase}
      />
      {saving.error && <Alert color="red">{saving.error.message}</Alert>}
      <DialogFooter pending={saving.isPending} onCancel={onClose}>
        <Button
          disabled={JSON.stringify(draft) === JSON.stringify(initial) || saving.isPending}
          onClick={() => saving.mutate()}
        >
          Save
        </Button>
      </DialogFooter>
    </Stack>
  );
}
