import {
  Button,
  Group,
  NumberInput,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Text,
} from "@mantine/core";
import { ChevronDown, RectangleHorizontal, RectangleVertical, Square } from "lucide-react";
import { memo, useState } from "react";

import { iconSizes } from "../../../theme";
import { ChipPopup } from "../../../ui/ChipPopup";
import { ChosenMark } from "../../../ui/NameWithFlags";
import { chipProps } from "../chip";
import { setSettings, useDraft, valueOf } from "./draft";
import { useComposerProfile } from "./profile";
import {
  aspects,
  firstTier,
  fits,
  limitSize,
  namedSize,
  parseSize,
  resolutions,
  sizeLabel,
  sizeOf,
} from "./size";

/** The Aspect chip: an aspect at one of the output's resolutions, or a custom width and height. */
export const SizePicker = memo(function SizePicker() {
  const { profile } = useComposerProfile();
  const kind = useDraft((draft) => draft.kind);
  const chosen = useDraft((draft) => draft.settings.size);
  const size = valueOf({ size: chosen }, profile, "size");
  // Sizes follow the model's card: its side multiple, and only those within its largest image.
  const multiple = profile?.sizeMultiple;
  const maxPixels = profile?.maxPixels;
  const named = namedSize(size, kind, multiple);
  // A size the model picks itself reads Auto and opens on the usual tier; a chosen one that no
  // aspect names opens Custom.
  const opening = named?.resolution ?? (chosen ? "custom" : firstTier[kind]);
  const [tab, setTab] = useState(opening);
  const [opened, setOpened] = useState(false);
  const parsed = parseSize(size);
  const Shape = !parsed
    ? Square
    : parsed.width > parsed.height
      ? RectangleHorizontal
      : parsed.width < parsed.height
        ? RectangleVertical
        : Square;
  return (
    <ChipPopup
      title="Size & Aspect"
      floating
      opened={opened}
      onOpenedChange={setOpened}
      leading={
        chosen && (
          <Button variant="default" onClick={() => setSettings({ size: undefined })}>
            Use Default
          </Button>
        )
      }
      target={
        <Button
          {...chipProps}
          aria-label="Aspect"
          aria-expanded={opened}
          leftSection={<Shape />}
          rightSection={<ChevronDown size={iconSizes.sm} />}
          onClick={() => {
            if (!opened) setTab(opening);
            setOpened(!opened);
          }}
        >
          {sizeLabel(chosen || named ? size : undefined, kind, multiple)}
        </Button>
      }
    >
      <Stack gap="sm">
        <SegmentedControl
          aria-label="Resolution"
          fullWidth
          value={tab}
          onChange={setTab}
          data={[...resolutions[kind], "Custom"].map((label) => ({
            label,
            value: label === "Custom" ? "custom" : label,
            disabled: label !== "Custom" && !fits(sizeOf("1:1", label, multiple), maxPixels),
          }))}
        />
        {tab === "custom" ? (
          <SimpleGrid cols={2} spacing="xs">
            {(["width", "height"] as const).map((key) => (
              <NumberInput
                key={`${key}-${size}`}
                label={key === "width" ? "Width" : "Height"}
                defaultValue={parsed?.[key] ?? ""}
                min={64}
                max={4096}
                step={multiple ?? 16}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                onBlur={(event) => {
                  const value = Number(event.currentTarget.value.replace(/\D/g, ""));
                  if (!value) return;
                  const next = { height: 1024, width: 1024, ...parsed, [key]: value };
                  setSettings({ size: limitSize(next.width, next.height, multiple, maxPixels) });
                }}
              />
            ))}
          </SimpleGrid>
        ) : (
          <Stack gap="2xs" role="group" aria-label="Aspect Presets">
            {aspects[kind].map((aspect) => {
              const at = sizeOf(aspect, tab, multiple);
              const selected = named?.aspect === aspect && named.resolution === tab;
              return (
                <Button
                  key={aspect}
                  fullWidth
                  justify="space-between"
                  variant="subtle"
                  color="gray"
                  aria-pressed={selected}
                  disabled={!fits(at, maxPixels)}
                  rightSection={
                    <Group gap="xs" wrap="nowrap">
                      <Text component="span" size="xs" c="dimmed">
                        {at.replace("x", " × ")}
                      </Text>
                      <ChosenMark chosen={selected} />
                    </Group>
                  }
                  onClick={() => setSettings({ size: at })}
                >
                  {aspect}
                </Button>
              );
            })}
          </Stack>
        )}
      </Stack>
    </ChipPopup>
  );
});
