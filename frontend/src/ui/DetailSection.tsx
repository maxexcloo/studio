import { ActionIcon, Group, Stack, Table, Text, Title, Tooltip } from "@mantine/core";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

import { useCopy } from "./clipboard";
import { compareNames } from "./compareNames";
import { icons } from "./icons";

/** A prompt or caption with its line breaks. */
export function DetailText({ children }: { children: ReactNode }) {
  return (
    <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
      {children}
    </Text>
  );
}

export function CopyDetail({ title, text }: { title: string; text: string }) {
  const copier = useCopy();
  return (
    <Tooltip label={copier.copied ? "Copied" : `Copy ${title}`}>
      <ActionIcon
        size="sm"
        my={-6}
        variant="subtle"
        color="gray"
        aria-label={`Copy ${title}`}
        disabled={!text}
        onClick={() => copier.copy(text)}
      >
        {copier.copied ? <Check size={14} /> : <icons.copy size={14} />}
      </ActionIcon>
    </Tooltip>
  );
}

/**
 * One Details section: its heading over its content, shown in full. Prompt and Negative Prompt take
 * a Copy beside the heading, which copies `copy`. Any `after` (the prompt's thinking) follows.
 */
export function DetailSection({
  title,
  copy,
  action,
  after,
  children,
}: {
  title: string;
  copy?: string;
  action?: ReactNode;
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Stack gap={6}>
      <Group justify="space-between" wrap="nowrap">
        <Title order={6}>{title}</Title>
        {copy !== undefined && <CopyDetail title={title} text={copy} />}
        {action}
      </Group>
      {children}
      {after}
    </Stack>
  );
}

/** Label and value rows A–Z by label, unless `inOrder`, the label column dimmed. */
export function DetailTable({
  title,
  rows,
  inOrder = false,
}: {
  title: string;
  rows: [string, ReactNode][];
  inOrder?: boolean;
}) {
  const shown = rows.filter(([, value]) => value != null && value !== "" && value !== false);
  if (!shown.length) return null;
  return (
    <DetailSection title={title}>
      <Table
        variant="vertical"
        layout="fixed"
        withRowBorders={false}
        verticalSpacing={4}
        horizontalSpacing={0}
      >
        <Table.Tbody>
          {(inOrder ? shown : shown.sort(([a], [b]) => compareNames(a, b))).map(
            ([label, value]) => (
              <Table.Tr key={label}>
                <Table.Th w={96} bg="transparent" fw={400} c="dimmed">
                  {label}
                </Table.Th>
                <Table.Td
                  c={value === "…" ? "dimmed" : undefined}
                  style={{ overflowWrap: "anywhere" }}
                >
                  {value}
                </Table.Td>
              </Table.Tr>
            ),
          )}
        </Table.Tbody>
      </Table>
    </DetailSection>
  );
}
