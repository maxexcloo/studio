import { Anchor, Group, Stack, Text } from "@mantine/core";
import type { ReactNode } from "react";
import { Link } from "react-router";

/**
 * A collection in the gallery (set, chat or comparison): its cover, then the title and details
 * below it, with any actions for the whole collection at the end of the caption.
 */
export function CollectionCard({
  cover,
  title,
  titleLink,
  details,
  trailing,
}: {
  cover: ReactNode;
  title: string;
  titleLink?: string | null;
  details: ReactNode[];
  trailing?: ReactNode;
}) {
  return (
    <Stack gap="2xs" miw={0}>
      {cover}
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Stack gap={0} miw={0}>
          {titleLink ? (
            <Anchor component={Link} to={titleLink} size="sm" fw={500} truncate title={title}>
              {title}
            </Anchor>
          ) : (
            <Text size="sm" fw={500} truncate title={title}>
              {title}
            </Text>
          )}
          {details.map((detail, index) => (
            <Text key={index} size="xs" c="dimmed" truncate>
              {detail}
            </Text>
          ))}
        </Stack>
        {trailing}
      </Group>
    </Stack>
  );
}
