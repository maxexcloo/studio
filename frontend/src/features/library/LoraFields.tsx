// A LoRA's catalogue entry, keyed by its Radiance adapter name: its family, how to prompt with it
// and the strengths it suits. Civitai imports add their details, kept as data.
import { NumberInput, SimpleGrid, Stack, Switch } from "@mantine/core";

import { NumberField, TextField, WordsField, withValue } from "./fields";
import type { FieldsProps, KindSpec } from "./RecordEditor";

function LoraFields({ data, onChange }: FieldsProps) {
  const field = { data, onChange };
  const range = Array.isArray(data.strengthRange) ? data.strengthRange : [];
  const bound = (at: 0 | 1, value: number | string) => {
    const next = [0, 1].map((each) =>
      each === at ? value : typeof range[each] === "number" ? range[each] : undefined,
    );
    const [low, high] = next;
    onChange(
      withValue(
        data,
        "strengthRange",
        typeof low === "number" && typeof high === "number" ? [low, high] : undefined,
      ),
    );
  };
  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <TextField
          {...field}
          field="family"
          label="Family"
          description="The model family it works with, such as qwen_image."
        />
        <TextField
          {...field}
          field="base"
          label="Base Model"
          description="What it was trained on."
        />
      </SimpleGrid>
      <Switch
        label="Hidden"
        description="Left out of LoRA pickers, chats and Dream; stacks that have it still run it."
        checked={data.hidden === true}
        onChange={(event) =>
          onChange(withValue(data, "hidden", event.currentTarget.checked || undefined))
        }
      />
      <WordsField
        {...field}
        field="triggers"
        label="Trigger Words"
        description="Added to the prompt when it runs."
      />
      <SimpleGrid cols={{ base: 1, sm: 3 }}>
        <NumberField {...field} field="strength" label="Default Strength" />
        <NumberInput
          label="Minimum"
          placeholder="Default"
          value={typeof range[0] === "number" ? range[0] : ""}
          onChange={(value) => bound(0, value)}
        />
        <NumberInput
          label="Maximum"
          placeholder="Default"
          value={typeof range[1] === "number" ? range[1] : ""}
          onChange={(value) => bound(1, value)}
        />
      </SimpleGrid>
      <WordsField {...field} field="tags" label="Tags" />
      <TextField
        {...field}
        field="guidance"
        label="Guidance"
        description="How to prompt with it."
        multiline
      />
      <TextField {...field} field="negative" label="Negative Prompt" multiline />
      <TextField {...field} field="note" label="Note" multiline />
      <TextField {...field} field="source" label="Source" placeholder="https://" />
    </Stack>
  );
}

export const loraSpec: KindSpec = {
  Fields: LoraFields,
  idLabel: "Adapter",
  kind: "loras",
  noun: "LoRA",
};
