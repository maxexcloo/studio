import { ActionIcon, Badge, Text, Tooltip } from "@mantine/core";
import { ArrowUp } from "lucide-react";
import { useMemo } from "react";

import { keepFocus } from "../../ui/keepFocus";
import { changeSummary } from "../generation/changeSummary";
import type { ChangeMode } from "./viewerReview";

import classes from "./ProposalLabel.module.css";

const modeLabels: Record<ChangeMode, string> = { edit: "Edit", recreate: "Recreate" };

/** The field's send (Generate, or Run for a proposal), last in its actions. */
export function SendButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label}>
      <ActionIcon
        variant="filled"
        aria-label={label}
        disabled={disabled}
        onPointerDown={keepFocus}
        onClick={onClick}
      >
        <ArrowUp size={16} />
      </ActionIcon>
    </Tooltip>
  );
}

/** Under a proposed prompt: its action and what changed from the text it replaced. */
export function ProposalLabel({
  mode,
  label,
  prompt,
  before,
}: {
  mode: ChangeMode;
  label: string;
  prompt: string;
  before: string;
}) {
  const changed = useMemo(
    () => changeSummary(before, prompt, 160) || label,
    [before, label, prompt],
  );
  return (
    <Text component="span" size="xs" c="dimmed" className={classes.change}>
      <Badge component="span" size="xs" aria-label="Proposed Action">
        {modeLabels[mode]}
      </Badge>
      <span>{changed}</span>
    </Text>
  );
}
