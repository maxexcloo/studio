import { Checkbox, Chip, Fieldset, Group, NumberInput, Stack, Text } from "@mantine/core";
import { modelName, type Profile } from "studio-web";

import { compareNames } from "../../../ui/compareNames";
import { SelectAll } from "../../../ui/SelectAll";
import { SelectionList } from "../../../ui/SelectionList";
import { TextBox } from "../../../ui/TextBox";
import { maxVariants, strengthChoices } from "./compare";
import { type CompareSetup, setPrompt, useDraft, valueOf } from "./draft";
import { useLoraCatalogue, useModelLoras } from "./loraData";
import { fits, parseSize, resolutions, sizeOf } from "./size";

/** The composer's own prompt, one variant per line; it follows typing, as the prompt box does. */
function PromptLines() {
  const prompt = useDraft((draft) => draft.prompt);
  return (
    <TextBox
      label="Prompts"
      description="One variant per line of the prompt."
      autosize
      minRows={3}
      maxRows={6}
      inline
      tools={[]}
      value={prompt}
      onChange={setPrompt}
    />
  );
}

/** The current size's aspect, as "W:H", for sizes at each resolution. */
function aspectOf(size: string | undefined) {
  const parsed = parseSize(size);
  return parsed ? `${parsed.width}:${parsed.height}` : "1:1";
}

/** What the chosen axis varies: models, LoRA strengths, resolutions, seeds or prompt lines. */
export function CompareFields({
  setup,
  profile,
  profiles,
  onChange,
}: {
  setup: CompareSetup;
  profile: Profile;
  profiles: Profile[];
  onChange: (patch: Partial<CompareSetup>) => void;
}) {
  const settings = useDraft((draft) => draft.settings);
  const stack = useDraft((draft) => draft.loras);
  const offered = useModelLoras(
    setup.axis === "lora" && !profile.cloud ? profile.id : undefined,
  ).ids;
  const catalogue = useLoraCatalogue(setup.axis === "lora");
  const loraName = (name: string) => catalogue.get(name)?.name || modelName(name);
  switch (setup.axis) {
    case "model": {
      const others = profiles.filter((each) => each.kind === "image" && each.id !== profile.id);
      const groups = [...new Set(others.map((each) => each.group))].map((group) => ({
        group,
        items: others
          .filter((each) => each.group === group)
          .map((each) => ({ label: each.name, value: each.id })),
      }));
      return (
        <SelectionList
          label="Models"
          groups={groups}
          value={setup.models}
          onChange={(models) => onChange({ models })}
          max={maxVariants - 1}
          searchable
          empty="No other models available."
        />
      );
    }
    case "lora": {
      const names = [
        ...new Set([...stack.map((lora) => lora.name), ...offered.map((each) => each.id)]),
      ].sort((a, b) => compareNames(loraName(a), loraName(b)));
      return (
        <>
          <SelectionList
            label="LoRAs"
            groups={[{ items: names.map((name) => ({ label: loraName(name), value: name })) }]}
            value={setup.loras.map(({ name }) => name)}
            onChange={(value) =>
              onChange({
                loras: value.map(
                  (name) =>
                    setup.loras.find((lora) => lora.name === name) ?? {
                      name,
                      strengths: [stack.find((lora) => lora.name === name)?.strength ?? 1],
                    },
                ),
              })
            }
            max={maxVariants}
            searchable
            empty="No compatible LoRAs."
          />
          <Checkbox
            label="Include Without Selected LoRAs"
            checked={setup.without}
            onChange={(event) => onChange({ without: event.currentTarget.checked })}
          />
          {setup.loras.length > 1 && (
            <Checkbox
              label="Mix Selected LoRAs"
              description="Run every combination of the selected strengths."
              checked={setup.mix}
              onChange={(event) => onChange({ mix: event.currentTarget.checked })}
            />
          )}
          {setup.loras.map(({ name, strengths }) => {
            const range = catalogue.get(name)?.range;
            const choices = [
              ...new Set([...strengthChoices(catalogue.get(name)), ...strengths]),
            ].sort((a, b) => a - b);
            const all = strengths.length === choices.length;
            const select = (values: number[]) =>
              onChange({
                loras: setup.loras.map((lora) =>
                  lora.name === name ? { name, strengths: values } : lora,
                ),
              });
            return (
              <Fieldset key={name} legend={loraName(name)} p="sm">
                <Stack gap="xs">
                  {range && (
                    <Text size="xs" c="dimmed">
                      Supports {range[0]} to {range[1]}.
                    </Text>
                  )}
                  <SelectAll
                    selected={all || (strengths.length > 0 && "mixed")}
                    onClick={() => select(all ? [] : choices)}
                  />
                  <Chip.Group
                    multiple
                    value={strengths.map(String)}
                    onChange={(values) => select(values.map(Number).sort((a, b) => a - b))}
                  >
                    <Group gap="xs" role="group" aria-label={`${loraName(name)} Strengths`}>
                      {choices.map((strength) => (
                        <Chip key={strength} value={String(strength)} size="xs" variant="light">
                          {strength}
                        </Chip>
                      ))}
                    </Group>
                  </Chip.Group>
                </Stack>
              </Fieldset>
            );
          })}
        </>
      );
    }
    case "size": {
      const aspect = aspectOf(valueOf(settings, profile, "size"));
      return (
        <SelectionList
          label="Resolutions"
          groups={[
            {
              // Only the resolutions the model's card says it makes.
              items: resolutions.image.flatMap((resolution) => {
                const size = sizeOf(aspect, resolution, profile.sizeMultiple);
                return fits(size, profile.maxPixels)
                  ? [{ label: `${resolution} · ${size.replace("x", " × ")}`, value: size }]
                  : [];
              }),
            },
          ]}
          value={setup.sizes}
          onChange={(sizes) => onChange({ sizes })}
          max={maxVariants}
          empty="No resolutions available."
        />
      );
    }
    case "seed":
      return (
        <NumberInput
          label="Seeds"
          min={2}
          max={maxVariants}
          allowDecimal={false}
          value={setup.seeds}
          onChange={(value) => {
            const seeds = Number(value);
            if (seeds >= 2 && seeds <= maxVariants) onChange({ seeds });
          }}
        />
      );
    case "prompt":
      return <PromptLines />;
  }
}
