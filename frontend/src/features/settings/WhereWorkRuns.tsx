import { SegmentedControl, Select, Stack } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, composerKeys, composerQueries, queries } from "studio-web";
import type { StoreWorkDefaults } from "studio-web/types";

import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { usePlugin } from "../auth/AccountGate";
import { ChipOption, ChipSelect } from "../generation/ChipSelect";
import { ModelSelect } from "../generation/composer/ModelPicker";
import { type Kind, ofKind, useModelName, useProfiles } from "../generation/composer/models";
import { useSave } from "./useSave";

type Work = StoreWorkDefaults;
type ModelKey = "editModel" | "imageModel" | "textModel" | "videoModel";

const lengths = [0, 5, 8, 10, 15].map((seconds) => ({
  value: String(seconds),
  label: seconds ? `${seconds} seconds` : "Auto",
}));

/** The chat models; the first writes when no text model is chosen. */
function useTextModels() {
  const models = useQuery(queries.models()).data?.data ?? [];
  return models.filter(({ capabilities }) => capabilities.kind === "chat");
}

/**
 * Settings › Where Work Runs: how new work starts for everyone. Each kind's default model decides
 * where it runs; a model someone picks in the composer, or a length they choose in Animate, still
 * wins for them.
 */
export function WhereWorkRuns() {
  const client = useQueryClient();
  const work = useQuery(composerQueries.work());
  const { profiles } = useProfiles();
  const modelName = useModelName();
  const texts = useTextModels();
  const dream = usePlugin("dream");
  const cloud = usePlugin("cloud");
  const save = useSave<Work, Partial<Work>>({
    queryKey: composerKeys.work,
    // Studio takes the whole set, here already showing the change; settings.work brings it to
    // every account.
    run: () =>
      api.request("PUT /api/admin/work", { body: client.getQueryData<Work>(composerKeys.work)! }),
    apply: (data, patch) => ({ ...data, ...patch }),
  });
  const data = work.data;
  if (!data)
    return work.error ? (
      <LoadFailed error={work.error}>Couldn't load Where Work Runs.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Where Work Runs" />
    );
  const modelRow = (key: ModelKey, kind: Kind, label: string, unset: string, edits = false) => {
    const offered = ofKind(profiles, kind).filter((profile) => !edits || profile.edit);
    const chosen = offered.find((profile) => profile.id === data[key]);
    return (
      <ModelSelect
        field
        name={label}
        profiles={offered}
        value={data[key] || null}
        onChange={(profile) => save.mutate({ [key]: profile.id })}
        onClear={() => save.mutate({ [key]: "" })}
        {...(!chosen && { label: data[key] ? modelName(data[key]) : unset })}
      />
    );
  };
  const side = (key: "dreamImageBackend" | "dreamVideoBackend", label: string) => (
    <SettingRow
      wide
      label={label}
      description={`Where Dream's ${label.toLowerCase()} run; Dream waits while that side is unavailable.`}
    >
      <SegmentedControl
        aria-label={`Dream ${label}`}
        fullWidth
        data={[
          { value: "cloud", label: "Cloud", disabled: !cloud },
          { value: "radiance", label: "Local" },
        ]}
        value={data[key]}
        onChange={(value) => save.mutate({ [key]: value as Work[typeof key] })}
      />
    </SettingRow>
  );
  return (
    <Stack gap="lg">
      {/* Owner order: Images, Videos, Dream, Text. */}
      <SettingGroup title="Images">
        <SettingRow
          wide
          label="Default Model"
          description="New drafts, chat runs and Dream start on this model, which also decides whether images run locally or in the cloud."
        >
          {modelRow("imageModel", "image", "Default Image Model", "Default (First Ready)")}
        </SettingRow>
        <SettingRow
          wide
          label="Default Edit Model"
          description="Edit runs on this model, else on the image's own model when it edits."
        >
          {modelRow("editModel", "image", "Default Edit Model", "Default (Best Editor)", true)}
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="Videos">
        <SettingRow
          wide
          label="Default Model"
          description="New drafts, chat runs and Dream start on this model, which also decides whether videos run locally or in the cloud."
        >
          {modelRow("videoModel", "video", "Default Video Model", "Default (First Ready)")}
        </SettingRow>
        <SettingRow
          wide
          label="Starting Clip Length"
          description="Sets a target length for new drafts and Dream. The selected model may have a shorter limit."
        >
          <Select
            aria-label="Starting Clip Length"
            allowDeselect={false}
            data={lengths}
            value={String(data.videoSeconds)}
            onChange={(value) => value && save.mutate({ videoSeconds: Number(value) })}
          />
        </SettingRow>
      </SettingGroup>
      {dream && (
        <SettingGroup title="Dream">
          {side("dreamImageBackend", "Images")}
          {side("dreamVideoBackend", "Videos")}
        </SettingGroup>
      )}
      <SettingGroup title="Text">
        <SettingRow
          wide
          label="Default Model"
          description="The model for prompt writing and other text work."
        >
          <ChipSelect
            field
            name="Default Text Model"
            searchable
            clearable
            nothingFoundMessage="No matches."
            data={texts.map(({ id, name }) => ({ value: id, label: name }))}
            value={data.textModel || null}
            renderOption={({ option, checked }) => (
              <ChipOption label={option.label} checked={checked} />
            )}
            onChange={(id) => save.mutate({ textModel: id ?? "" })}
            label={
              texts.find(({ id }) => id === data.textModel)?.name ??
              (data.textModel ? modelName(data.textModel) : "Default (First Ready)")
            }
            disabled={!texts.length && !data.textModel}
          />
        </SettingRow>
      </SettingGroup>
    </Stack>
  );
}
