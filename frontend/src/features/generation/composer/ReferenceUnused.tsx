import { ActionIcon, Stack, Text, Tooltip } from "@mantine/core";

import { icons } from "../../../ui/icons";
import { PickerGrid } from "../PickerGrid";
import { PickerTile } from "../PickerTile";
import type { Reference } from "./draft";
import { mediaThumb, referenceName } from "./referenceMedia";

/** References the model can't place: they stay in the draft, blocking Generate, until removed. */
export function NotUsed({
  unused,
  references,
  onView,
  onRemove,
}: {
  unused: Reference[];
  references: Reference[];
  onView: (reference: Reference) => void;
  onRemove: (reference: Reference) => void;
}) {
  if (!unused.length) return null;
  return (
    <Stack gap="xs" component="section" aria-label="Unused References">
      <Text size="sm" fw={500}>
        Not Used
      </Text>
      <Text size="xs" c="dimmed">
        These images don't fit the selected model's slots. Remove them here or choose another model.
      </Text>
      <PickerGrid label="Unused References">
        {unused.map((reference) => {
          const label = referenceName(reference, references);
          return (
            <PickerTile
              key={`${reference.role}:${reference.id}`}
              label={`Preview ${label}`}
              image={mediaThumb(reference.id)}
              onToggle={() => onView(reference)}
              action={
                <Tooltip label="Remove">
                  <ActionIcon
                    variant="default"
                    aria-label={`Remove ${label}`}
                    onClick={() => onRemove(reference)}
                  >
                    <icons.clear size={16} />
                  </ActionIcon>
                </Tooltip>
              }
            />
          );
        })}
      </PickerGrid>
    </Stack>
  );
}
