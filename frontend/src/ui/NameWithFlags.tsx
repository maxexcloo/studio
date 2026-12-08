import { Badge, Group } from "@mantine/core";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

import { iconSizes } from "../theme";

/**
 * A record's name with its flags (AI, Failing, Default) right after it, outside any link or button
 * the name is, at one fixed gap; a narrow row wraps or truncates the name, never the flags.
 */
export function NameWithFlags({ name, flags }: { name: ReactNode; flags?: ReactNode }) {
  if (!flags) return name;
  return (
    <Group component="span" gap="xs" wrap="nowrap" align="center" miw={0}>
      {name}
      <Group component="span" gap="xs" wrap="nowrap" flex="none">
        {flags}
      </Group>
    </Group>
  );
}

/** The orange flag of an AI-drafted record. */
export function AiFlag() {
  return (
    <Badge component="span" color="orange">
      AI
    </Badge>
  );
}

/** The check after a chosen option's name, the same in every list; hidden keeps its room. */
export function ChosenMark({ chosen }: { chosen: boolean }) {
  return <Check size={iconSizes.sm} aria-hidden visibility={chosen ? undefined : "hidden"} />;
}
