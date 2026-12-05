import { Text } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { type ComponentProps, useRef, useState } from "react";
import { api } from "studio-web";

import type { Action } from "../../ui/ActionBar";
import { icons } from "../../ui/icons";
import { TextBox } from "../../ui/TextBox";
import { changeSummary } from "../generation/changeSummary";
import { useAccess } from "../generation/composer/access";
import { useChatModel } from "../generation/composer/models";

/**
 * One brief text box. The Brief itself has an AI tool: Studio's chat model suggests one from the
 * project's name, or improves what is written, replacing it in place with Undo. A reply to text
 * that changed meanwhile is dropped.
 */
export function ProjectBriefField({
  assisted,
  name,
  value,
  onChange,
  ...props
}: Pick<
  ComponentProps<typeof TextBox>,
  "label" | "description" | "inline" | "autosize" | "maxLength"
> & {
  assisted: boolean;
  name: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const access = useAccess();
  const chat = useChatModel();
  const latest = useRef({ name, value });
  latest.current = { name, value };
  const [proposal, setProposal] = useState<{ before: string; after: string }>();
  const shown = proposal?.after === value ? proposal : undefined;
  const summary = shown?.before && changeSummary(shown.before, shown.after);
  const write = useMutation({
    mutationFn: (sent: { name: string; value: string }) =>
      api.request("POST /api/plugins/chat/assistant", {
        body: {
          action: "brief",
          model: chat ?? "",
          prompt: [sent.name, sent.value].filter(Boolean).join("\n\n"),
        },
      }),
  });
  const label = `${value.trim() ? "Improve" : "Suggest"} ${props.label}`;
  const writeAction: Action = {
    id: "write",
    icon: icons.assistant,
    label,
    disabled: write.isPending || !(name.trim() || value.trim()),
    onClick: () =>
      write.mutate(latest.current, {
        onSuccess: ({ text }, sent) => {
          const now = latest.current;
          const next = text?.trim();
          if (!next || now.name !== sent.name || now.value !== sent.value) return;
          setProposal({ before: shown?.before ?? sent.value, after: next });
          onChange(next);
        },
      }),
  };
  const undo: Action[] = shown
    ? [
        {
          id: "undo",
          icon: icons.undo,
          label: "Undo",
          onClick: () => {
            setProposal(undefined);
            onChange(shown.before);
          },
        },
      ]
    : [];
  // With a proposal to take back, the tool is a menu of Undo and another go.
  const tool: Action = shown
    ? { id: "assistant", icon: icons.assistant, label, menu: [undo, [writeAction]] }
    : writeAction;
  return (
    <TextBox
      {...props}
      minRows={2}
      value={value}
      onChange={(text) => {
        setProposal(undefined);
        onChange(text);
      }}
      tools={assisted && access.assistant && chat ? [tool] : undefined}
      busy={write.isPending ? "Writing…" : undefined}
      below={
        shown && (
          <Text size="xs" c="dimmed" role="status">
            {shown.before ? "Improved" : "Suggested"}
            {summary && ` · ${summary}`}
          </Text>
        )
      }
    />
  );
}
