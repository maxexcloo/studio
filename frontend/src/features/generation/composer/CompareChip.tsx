import { Button, Select, Stack, Text } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { memo, useState } from "react";

import { iconSizes } from "../../../theme";
import { ChipPopup } from "../../../ui/ChipPopup";
import { EmptyState } from "../../../ui/EmptyState";
import { icons } from "../../../ui/icons";
import { plural } from "../../../ui/plural";
import { useRemembered } from "../../auth/useRemembered";
import { chipProps } from "../chip";
import { useAccess } from "./access";
import { compareAxes, comparisonVariants, maxVariants, newComparison } from "./compare";
import { CompareFields } from "./CompareFields";
import { type CompareSetup, getDraft, updateDraft, useDraft } from "./draft";
import { useLoraCatalogue } from "./loraData";
import { useComposerProfile } from "./profile";

type Remembered = Partial<Omit<CompareSetup, "axis">>;

/**
 * The Compare chip (images): the draft runs as variants that differ along one axis, queued
 * together as one comparison; everything else follows the composer.
 */
export const CompareChip = memo(function CompareChip() {
  const access = useAccess();
  const [opened, setOpened] = useState(false);
  const { profile, profiles } = useComposerProfile();
  // The choices last made on each axis start the next comparison.
  const [remembered, setRemembered] = useRemembered<Remembered>("compare-setup", {});
  const setup = useDraft((draft) => draft.compare);
  // While comparing, the variant count follows the prompt (each line is one on the Prompt axis).
  const draft = useDraft((each) => (each.compare ? each : null));
  const catalogue = useLoraCatalogue(Boolean(setup));
  if (!access.compare || !profile || profile.cloud) return null;
  const count = draft ? comparisonVariants(draft, profile, profiles, catalogue).length : 0;
  const apply = (next: CompareSetup | null) => {
    updateDraft({ compare: next });
    if (next) {
      const { axis: _axis, ...choices } = next;
      setRemembered(choices);
    }
  };
  const start = (axis: CompareSetup["axis"]) =>
    apply({
      ...newComparison(axis),
      ...remembered,
      axis,
      // A LoRA comparison starts from the draft's enabled LoRAs at their strengths.
      ...(axis === "lora" &&
        !remembered.loras?.length && {
          loras: getDraft()
            .loras.filter((lora) => lora.enabled)
            .map((lora) => ({ name: lora.name, strengths: [lora.strength] })),
        }),
    });
  return (
    <ChipPopup
      title="Compare"
      name={
        <Select
          size="sm"
          flex="1 1 0"
          miw={0}
          aria-label="What to Vary"
          placeholder="What to Vary"
          data={compareAxes}
          value={setup?.axis ?? null}
          allowDeselect={false}
          comboboxProps={{ withinPortal: false }}
          onChange={(value) => value && start(value as CompareSetup["axis"])}
        />
      }
      opened={opened}
      onOpenedChange={setOpened}
      target={
        <Button
          {...chipProps}
          aria-expanded={opened}
          variant={setup ? "light" : "default"}
          onClick={() => setOpened(!opened)}
          leftSection={<icons.compare />}
          rightSection={<ChevronDown size={iconSizes.sm} />}
        >
          {setup ? `Compare · ${count}` : "Compare"}
        </Button>
      }
      onClear={setup ? () => apply(null) : undefined}
      spacious
    >
      {setup ? (
        <Stack gap="sm">
          <CompareFields
            setup={setup}
            profile={profile}
            profiles={profiles}
            onChange={(patch) => apply({ ...setup, ...patch })}
          />
          <Text size="xs" c={count > maxVariants ? "red" : "dimmed"}>
            {setup.axis === "model" && `Includes the current model, ${profile.name}. `}
            {plural(count, "variant")} · choose 2–{maxVariants}. Everything else follows the
            composer.
          </Text>
        </Stack>
      ) : (
        <EmptyState fill>Choose what to vary.</EmptyState>
      )}
    </ChipPopup>
  );
});
