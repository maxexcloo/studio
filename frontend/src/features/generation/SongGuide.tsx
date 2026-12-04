import { Alert, Button, NumberInput, Stack } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import type { ComposerInput } from "../../../../shared/generation-input";
import { ChipPopup } from "../../ui/ChipPopup";
import { chipProps } from "./chip";
import { GalleryChoices } from "./GalleryChoices";
import { useReferenceBrowser } from "./useReferenceBrowser";

type Guide = ComposerInput["audioGuide"];

export function SongGuide({
  guide,
  frames,
  available,
  onChange,
}: {
  guide: Guide;
  frames: number;
  available: boolean;
  onChange: (guide: Guide) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [preview, setPreview] = useState(false);
  const browser = useReferenceBrowser();
  return (
    <ChipPopup
      title="Song Guide"
      wide
      opened={opened}
      onOpenedChange={setOpened}
      trap={!preview}
      covered={preview}
      target={
        <Button
          {...chipProps}
          aria-label="Song Guide"
          aria-expanded={opened}
          rightSection={<ChevronDown size={14} />}
          onClick={() => setOpened(!opened)}
        >
          {guide ? "Song Guide Set" : "Song Guide"}
        </Button>
      }
      onClear={guide && (() => onChange(undefined))}
    >
      {available ? (
        <Stack gap="xs" h="min(30rem, 65dvh)">
          <NumberInput
            key={guide?.assetId}
            label="Guide Frame"
            description="Uses up to 15.6 seconds of audio from the selected video. Negative frames count from the end."
            defaultValue={guide?.frame ?? 0}
            disabled={!guide}
            min={-frames}
            max={frames - 1}
            allowDecimal={false}
            onBlur={(event) => {
              if (!guide) return;
              const frame = Number(event.currentTarget.value);
              if (Number.isInteger(frame)) onChange({ ...guide, frame });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
          <GalleryChoices
            label="Song Guide Videos"
            kind="video"
            browser={browser}
            enabled={opened}
            onLayer={setPreview}
            tile={(item, name) => ({
              label: `Use Audio from ${name}`,
              selected: guide?.assetId === item.id,
              disabled: false,
              onToggle: () =>
                onChange(
                  guide?.assetId === item.id
                    ? undefined
                    : { assetId: item.id, frame: guide?.frame },
                ),
            })}
          />
        </Stack>
      ) : (
        <Alert>Choose a model with song guides or clear the selected video.</Alert>
      )}
    </ChipPopup>
  );
}
