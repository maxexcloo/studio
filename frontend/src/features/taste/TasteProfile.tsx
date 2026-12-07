import { Button, Group, Pill, Stack, Switch, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api } from "studio-web";
import { tasteQueries } from "studio-web/taste";
import type { TasteMarks } from "studio-web/types";

import { compareNames } from "../../ui/compareNames";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { PreviewList } from "../../ui/PreviewList";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { usePlugin } from "../auth/AccountGate";
import { useProfiles } from "../generation/composer/models";
import { LearntTaste } from "./LearntTaste";
import { shapeName } from "./shapeName";
import { type MarkKind, markKinds, marks, useTasteEdit } from "./tasteEdit";
import { type Editing, TasteEditors, areas } from "./TasteEditors";

const markLabels: Record<MarkKind, string> = {
  loras: "LoRA",
  models: "Model",
  shapes: "Shape",
  tags: "Tag",
  words: "Word",
};

/** Values the person can remove directly, A–Z, else None. */
function Pills({
  values,
  name,
  remove,
}: {
  values: { key: string; label: string }[];
  name: string;
  remove: (key: string) => void;
}) {
  if (!values.length) return "None";
  return (
    <PreviewList items={[...values].sort((a, b) => compareNames(a.label, b.label))} inline>
      {(shown) => (
        <Group component="span" gap={4} mt={4}>
          {shown.map(({ key, label }) => (
            <Pill
              key={key}
              withRemoveButton
              onRemove={() => remove(key)}
              // Standing alone, the remove button is the only way to remove a value by keyboard.
              removeButtonProps={{
                "aria-hidden": false,
                tabIndex: 0,
                "aria-label": `Remove ${label} from ${name}`,
              }}
            >
              {label}
            </Pill>
          ))}
        </Group>
      )}
    </PreviewList>
  );
}

/** Settings › Taste: what Studio learnt from ratings, the person's own rules and where taste applies. */
export function TasteProfile({ heading }: { heading: ReactNode }) {
  const taste = useQuery(tasteQueries.profile());
  const dream = usePlugin("dream");
  const { profiles } = useProfiles();
  const edit = useTasteEdit();
  const [editing, setEditing] = useState<Editing>(null);
  const [confirming, setConfirming] = useState<"clear" | "reset" | null>(null);
  const reset = useMutation({
    mutationFn: () =>
      confirming === "clear"
        ? api.request("DELETE /api/plugins/taste/profile")
        : api.request("POST /api/plugins/taste/reset"),
    onSuccess: () => setConfirming(null),
  });
  // Taste's events refresh what it learnt once the refresh finishes.
  const refresh = useMutation({
    mutationFn: () => api.request("POST /api/plugins/taste/refresh"),
  });
  const data = taste.data;
  const header = (
    <SectionHeader heading={heading}>
      <SectionToolbar
        label="Taste"
        actions={
          <ToolbarAction
            label="Refresh"
            aria-label="Refresh Learnt Taste"
            icon={icons.refresh}
            variant="default"
            disabled={refresh.isPending || !data?.learnt?.samples}
            onClick={() => refresh.mutate()}
          />
        }
      />
    </SectionHeader>
  );
  if (!data)
    return (
      <Stack gap="md">
        {header}
        {taste.error ? (
          <LoadFailed error={taste.error}>Couldn't load Taste.</LoadFailed>
        ) : (
          <LoadingState fill label="Loading Taste" />
        )}
      </Stack>
    );
  const own = data.preferences;
  const save = edit.mutateAsync;
  const nameOf = (kind: MarkKind, value: string) =>
    kind === "models"
      ? (profiles.find((profile) => profile.id === value)?.name ?? value)
      : kind === "shapes"
        ? shapeName(value)
        : value;
  const pills = (list: TasteMarks) =>
    markKinds.flatMap((kind) =>
      (list[kind] ?? []).map((value) => ({
        key: `${kind}:${value}`,
        kind,
        value,
        label: `${markLabels[kind]}: ${nameOf(kind, value)}`,
      })),
    );
  const marked = (list: "favourites" | "less", label: string) => {
    const values = pills(own[list]);
    return (
      <SettingRow
        label={label}
        description={
          <Pills
            values={values}
            name={label}
            remove={(key) => {
              const { kind, value } = values.find((entry) => entry.key === key)!;
              edit.mutate({ [list]: { add: marks(kind, []), remove: marks(kind, [value]) } });
            }}
          />
        }
      >
        <Button
          size="compact-sm"
          variant="default"
          aria-label={`Edit ${label}`}
          onClick={() => setEditing(list)}
        >
          Edit
        </Button>
      </SettingRow>
    );
  };
  const empty =
    !own.notes &&
    !own.exclusions?.length &&
    !pills(own.favourites).length &&
    !pills(own.less).length;
  return (
    <Stack gap="lg">
      {header}
      <LearntTaste taste={data} />
      <SettingGroup title="Your Rules">
        <SettingRow
          label="Exclusions"
          description={
            <>
              <Text span inherit display="block">
                Always leave these out.
              </Text>
              {own.exclusions?.length ? (
                <Pills
                  values={own.exclusions.map((value) => ({ key: value, label: value }))}
                  name="Exclusions"
                  remove={(value) => edit.mutate({ exclusions: { remove: [value] } })}
                />
              ) : null}
            </>
          }
        >
          <Button
            size="compact-sm"
            variant="default"
            aria-label="Edit Exclusions"
            onClick={() => setEditing("exclusions")}
          >
            Edit
          </Button>
        </SettingRow>
        {marked("favourites", "Favourites")}
        {marked("less", "Prefer Less")}
        <SettingRow
          label="Taste Notes"
          description={
            own.notes ? (
              <Text span size="sm" c="text" style={{ whiteSpace: "pre-wrap" }}>
                {own.notes}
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
            onClick={() => setEditing("notes")}
          >
            Edit
          </Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Use My Taste In">
        {areas
          .filter(([key]) => dream || key !== "dream")
          .map(([key, label, description]) => (
            <SettingRow key={key} label={label} description={description}>
              <Button
                size="compact-sm"
                variant="default"
                aria-label={`Edit ${label} Guidance`}
                onClick={() => setEditing({ area: key })}
              >
                Guidance
              </Button>
              <Switch
                aria-label={`Use My Taste in ${label}`}
                checked={own.areas[key].taste}
                onChange={(event) =>
                  edit.mutate({ areas: { [key]: { taste: event.currentTarget.checked } } })
                }
              />
            </SettingRow>
          ))}
      </SettingGroup>
      <SettingGroup danger>
        <SettingRow
          label="Reset Learnt Taste"
          description="Rebuild what Studio learnt from your ratings and keep your preferences."
        >
          <Button
            size="compact-sm"
            color="red"
            variant="light"
            onClick={() => setConfirming("reset")}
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
            disabled={empty && !data.learnt?.samples}
            onClick={() => setConfirming("clear")}
          >
            Clear
          </Button>
        </SettingRow>
      </SettingGroup>
      <TasteEditors editing={editing} own={own} save={save} onClose={() => setEditing(null)} />
      <ConfirmDialog
        opened={confirming === "reset"}
        title="Reset Learnt Taste"
        action="Reset"
        pending={reset.isPending}
        onConfirm={() => reset.mutate()}
        onClose={() => setConfirming(null)}
      >
        Studio forgets what it learnt from your ratings and learns it again. Your preferences,
        favourites and exclusions stay.
      </ConfirmDialog>
      <ConfirmDialog
        opened={confirming === "clear"}
        title="Clear Taste Profile"
        action="Clear"
        pending={reset.isPending}
        onConfirm={() => reset.mutate()}
        onClose={() => setConfirming(null)}
      >
        Studio forgets what it learnt, your preferences, favourites and exclusions. Your gallery and
        likes stay.
      </ConfirmDialog>
    </Stack>
  );
}
