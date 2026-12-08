// A model record: Radiance's card read-only, then the family and request defaults Studio applies.
// The backend accepts exactly these default keys (internal/plugins/library/entries.go).
import { Autocomplete, Select, SimpleGrid, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { queries } from "studio-web";

import { SettingGroup } from "../../ui/SettingRows";
import { useProfiles } from "../generation/composer/models";
import { dataOf, textOf } from "./entries";
import { NumberField, TextField, withValue } from "./fields";
import { ModelCard, cardKind } from "./ModelCard";
import type { FieldsProps, KindSpec } from "./RecordEditor";
import { useLibraryModels } from "./useLibraryModels";

/** The families Studio knows from its models, for the Family field's suggestions. */
function useFamilies() {
  const models = useQuery(queries.models()).data?.data ?? [];
  return [...new Set(models.flatMap(({ family }) => (family ? [family] : [])))].sort();
}

function ModelFields({ data, id, onChange }: FieldsProps) {
  const card = useLibraryModels().rows.find((row) => row.id === id)?.card;
  const stated = cardKind(card);
  const kind = stated ?? (textOf(data.kind) || "image");
  // What a model makes is the card's to say; the record follows it.
  useEffect(() => {
    if (stated && stated !== data.kind) onChange({ ...data, kind: stated });
  }, [stated, data, onChange]);
  const families = useFamilies();
  const defaults = dataOf({ data: data.defaults ?? {} });
  const { profiles } = useProfiles();
  const transparent = profiles.some((profile) => profile.id === id && profile.transparent);
  const put = (next: typeof defaults) =>
    onChange(withValue(data, "defaults", Object.keys(next).length ? next : undefined));
  const field = { data: defaults, onChange: put };
  return (
    <Stack gap="md">
      {card && <ModelCard card={card} />}
      <Autocomplete
        label="Family"
        description="The family its LoRAs and guide are chosen for."
        data={families}
        value={textOf(data.family)}
        onChange={(value) => onChange(withValue(data, "family", value.trim() || undefined))}
      />
      {kind === "chat" ? (
        <Text size="sm" c="dimmed">
          Chat models take no generation defaults.
        </Text>
      ) : (
        <SettingGroup title="Generation Defaults">
          <Text size="xs" c="dimmed">
            Empty fields leave Radiance's own default in place.
          </Text>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextField {...field} field="size" label="Size" placeholder="1024x1024" />
            <NumberField {...field} field="num_inference_steps" label="Steps" />
            {kind === "image" && <NumberField {...field} field="n" label="Images" />}
            {kind === "video" && <NumberField {...field} field="seconds" label="Seconds" />}
            <NumberField {...field} field="guidance_scale" label="Guidance" />
            <NumberField {...field} field="true_cfg_scale" label="True CFG" />
            <TextField {...field} field="sampler" label="Sampler" placeholder="Default" />
            <TextField {...field} field="scheduler" label="Scheduler" placeholder="Default" />
            <NumberField {...field} field="seed" label="Seed" />
            {kind === "image" && (
              <>
                <Select
                  label="Format"
                  placeholder="Default"
                  clearable
                  data={[
                    { value: "png", label: "PNG" },
                    { value: "jpeg", label: "JPEG" },
                    { value: "webp", label: "WebP" },
                  ]}
                  value={textOf(defaults.output_format) || null}
                  onChange={(value) =>
                    put(withValue(defaults, "output_format", value ?? undefined))
                  }
                />
                <TextField {...field} field="quality" label="Quality" placeholder="Default" />
                {(transparent || defaults.background !== undefined) && (
                  <Select
                    label="Background"
                    placeholder="Default"
                    clearable
                    data={[
                      { value: "auto", label: "Auto" },
                      { value: "opaque", label: "Opaque" },
                      { value: "transparent", label: "Transparent" },
                    ]}
                    value={textOf(defaults.background) || null}
                    onChange={(value) => put(withValue(defaults, "background", value ?? undefined))}
                  />
                )}
              </>
            )}
          </SimpleGrid>
          {(Number(defaults.guidance_scale ?? defaults.true_cfg_scale) > 1 ||
            Boolean(defaults.negative_prompt)) && (
            <TextField {...field} field="negative_prompt" label="Negative Prompt" multiline />
          )}
        </SettingGroup>
      )}
    </Stack>
  );
}

export const modelSpec: KindSpec = {
  Fields: ModelFields,
  idLabel: "Radiance Model",
  initial: { defaults: {}, kind: "image" },
  kind: "models",
  noun: "Model",
};
