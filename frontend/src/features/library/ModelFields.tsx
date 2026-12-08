// A model record: what Radiance's model makes, its family and the request defaults Studio applies.
// The backend accepts exactly these default keys (internal/plugins/library/entries.go).
import { Input, SegmentedControl, Select, SimpleGrid, Stack, Text } from "@mantine/core";

import { SettingGroup } from "../../ui/SettingRows";
import { useProfiles } from "../generation/composer/models";
import { dataOf, textOf } from "./entries";
import { NumberField, TextField, withValue } from "./fields";
import type { FieldsProps, KindSpec } from "./RecordEditor";

const makes = [
  { value: "image", label: "Image" },
  { value: "video", label: "Video" },
  { value: "chat", label: "Chat" },
];

function ModelFields({ data, id, onChange }: FieldsProps) {
  const kind = textOf(data.kind) || "image";
  const defaults = dataOf({ data: data.defaults ?? {} });
  const { profiles } = useProfiles();
  const transparent = profiles.some((profile) => profile.id === id && profile.transparent);
  const put = (next: typeof defaults) =>
    onChange(withValue(data, "defaults", Object.keys(next).length ? next : undefined));
  const field = { data: defaults, onChange: put };
  return (
    <Stack gap="md">
      <Input.Wrapper label="Makes">
        <SegmentedControl
          fullWidth
          aria-label="Makes"
          data={makes}
          value={kind}
          onChange={(value) => onChange({ ...data, kind: value })}
        />
      </Input.Wrapper>
      <TextField
        data={data}
        onChange={onChange}
        field="family"
        label="Family"
        description="The family its LoRAs are chosen for, such as qwen_image."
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
